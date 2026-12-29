// The development flow, run by the engine as its agent: flow.ts AFTER RUN_DIR
// Every step is chosen by reading the log again, so resuming is the same as going on.
import { execFileSync } from 'node:child_process'
import { closeSync, constants, cpSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync,readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { answers, freeze, told, unchanged } from './criteria.ts'
import { prepare, pullRequest } from './deliver.ts'
import { notices, reported, type Event } from './notices.ts'
import type { Setup } from './init.ts'
import { guarded } from './git.ts'
import { tidy } from './run.ts'
import { legacy, type Check, type Project, type Type } from './project.ts'
import { weaker } from './weaker.ts'

export type Run = { id: string, request: string, base: string, parts: string, dir: string,
  /** The project's repository, whose worktree the run uses. Runs from before worktrees have a clone instead. */ source?: string,
  /** Branch of the project the run started from. */ branch?: string,
  /** The project's own flow, read from the base commit. Runs from before it existed have none. */ flow?: Project }
export type Analysis = { type: Type, size: string, summary: string, plan: string[], criteria: string[] }
export type Verdict = { verdict: 'passed' | 'failed' | 'unverified', report: string }
export type Context = { run: Run, project: Project, repo: string, out: string, signal: AbortSignal,
  /** What the person answered each time they sent a version back, oldest first. */
  returned: string[],
  /** What this same check reported about earlier versions, or before it could finish with this one. */
  earlier: string,
  /** Existing tests that say less in the version being checked, one per line. */
  weaker: string,
  /** Saves what an agent spent or did next to the run. */
  note: (text: string) => Promise<void> }
/** Everything that touches a model, a compiler or an app. Tests replace it whole. */
export type Parts = {
  names: { analysis: string, development: string, review: string, qa: string }
  analyze(c: Context): Promise<Analysis>
  /** Edits the files and returns the body of the commit message. */
  develop(c: Context, a: Analysis, feedback: string): Promise<string>
  /** Runs the project's automated tests on the commit. */
  verify(c: Context, commit: string): Promise<{ passed: boolean, report: string }>
  review(c: Context, a: Analysis, commit: string): Promise<Verdict>
  qa(c: Context, a: Analysis, commit: string): Promise<Verdict>
  /** For `deadflow init`: writes .deadflow in the folder, or corrects it when there is a problem. */
  configure(folder: string, fixed: Pick<Project, 'flows' | 'delivery'>, problem: string, signal: AbortSignal): Promise<Setup>
  /** For `deadflow init`: what a configuration nobody has looked at asks for and cannot have, or nothing. It starts nothing. */
  refuses(c: Context, commit: string): Promise<string | undefined>
  /** For `deadflow init`: runs the tests and prepares what QA uses, with no model. An error means this Mac cannot tell now. */
  tryOut(c: Context, commit: string): Promise<{ passed: boolean, report: string }>
}
// Versions a reviewer or a tester rejected, and attempts in all: a typo that does not compile is cheap.
const MAX_ROUNDS = 3, MAX_COMMITS = 6
const MAX_NOTE = 20_000, CUT = '\n[cut here: it was longer]'

let n = Number(process.argv[2])
const dir = process.argv[3], log = join(dir, 'events.jsonl'), repo = join(dir, 'repo'), out = join(dir, 'out')
const run: Run = { ...JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')), dir }
const project = run.flow ?? legacy()
const parts: Parts = (await import(run.parts)).default
mkdirSync(out, { recursive: true })

const stop = new AbortController()
// The engine closes stdin when it cancels or dies. Whatever we started has to die with us.
process.stdin.resume().on('end', () => { stop.abort(); setTimeout(() => process.exit(1), 100) })
process.stdout.on('error', () => { stop.abort(); process.exit(1) })

const events = (): Event[] => readFileSync(log, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l))
/** Returns the kind the engine saved, which can be a refusal. */
async function emit(stage: string, by: string, kind: string, commit = '', note = '') {
  const mine = ++n
  process.stdout.write(JSON.stringify({ n: mine, stage, by, kind, commit, note: note.length > MAX_NOTE ? note.slice(0, MAX_NOTE - CUT.length) + CUT : note }) + '\n')
  for (;;) {
    const saved = events().find(e => e.agent_n === mine)
    if (saved) return saved.kind
    await sleep(20, undefined, { signal: stop.signal })
  }
}
const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-c', 'commit.gpgsign=false',
  // Nothing may go on writing in .git while it is copied.
  '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
  '-c', 'user.name=DeadFlow', '-c', 'user.email=deadflow@localhost.invalid', ...args], { cwd: repo, env: guarded(repo), encoding: 'utf8' }).trim()
const gitDir = join(repo, '.git'), kept = join(dir, 'git')
/** Git runs programs named in its own files, and development can write in the worktree. So its .git, a file that says where the repository is,
 * is copied outside before each round. In a run with a clone it is the whole folder... */
function keepGit() {
  rmSync(kept + '.new', { recursive: true, force: true })
  cpSync(gitDir, kept + '.new', { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
  renameSync(kept + '.new', kept)
}
/** ...and put back before Git is used again, also after an interruption. Repositories inside it become plain folders. */
function restoreGit() {
  if (existsSync(kept)) { rmSync(gitDir, { recursive: true, force: true }); renameSync(kept, gitDir) }
  const plain = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (path === gitDir) continue
      if (entry.name.toLowerCase() === '.git') rmSync(path, { recursive: true, force: true })
      else if (entry.isDirectory()) plain(path)
    }
  }
  plain(repo)
}
const context = (stage: string, by: string, head?: string): Context =>
  ({ run, project, repo, out, signal: stop.signal, earlier: reported(events(), stage),
    weaker: events().find(e => e.kind === 'tests.weakened' && e.commit === head)?.note ?? '',
    returned: events().filter(e => e.kind === 'decision.returned').map(e => e.note), note: async text => { await emit(stage, by, 'progress', '', text) } })
async function accepted(stage: string, by: string, kind: string, commit: string, note = '') {
  const saved = await emit(stage, by, kind, commit, note)
  if (saved !== (kind === 'integrate' ? 'integrated' : kind)) throw Error(`the engine answered ${saved} to ${kind}`)
}

async function step(): Promise<boolean> {
  const all = events()
  const commits = all.filter(e => e.kind === 'commit').map(e => e.commit)
  const head = commits.at(-1)
  const has = (kind: string) => all.some(e => e.kind === kind && e.commit === head)
  const analysisFile = join(out, 'analysis.json')
  const { names } = parts

  if (!all.some(e => e.kind === 'analysis.done')) {
    await emit('analysis', names.analysis, 'stage.started')
    const analysis = await parts.analyze(context('analysis', names.analysis))
    const text = JSON.stringify(analysis, null, 2)
    writeFileSync(analysisFile, text)
    // Before saying it is done: a finished analysis always has its criteria frozen.
    await accepted('analysis', 'flow', 'criteria.frozen', '', freeze(text, analysis.criteria))
    await emit('analysis', names.analysis, 'analysis.done', '', `${analysis.type}, ${analysis.size}: ${analysis.summary}`)
    return true
  }
  const text = readFileSync(analysisFile, 'utf8')
  if (!unchanged(all, text)) throw Error(`${analysisFile} is not the analysis this run froze; put it back or cancel the run`)
  const analysis: Analysis = JSON.parse(text)
  if (run.flow && !head && !all.some(e => e.kind === 'flow.required')) {
    // From here on the engine itself refuses to deliver a commit without these.
    await accepted('analysis', 'flow', 'flow.required', '', project.flows[analysis.type].flat().filter(s => s !== 'approval').join(','))
    return true
  }
  const failed = ['tests.failed', 'review.failed', 'qa.failed', 'decision.returned'].some(has)

  if (!head || failed) {
    // A person who sends it back gives it a new set of rounds.
    const since = all.slice(all.findLastIndex(e => e.kind === 'decision.returned') + 1)
    const count = (kind: string) => since.filter(e => e.kind === kind).length
    const rounds = new Set(since.filter(e => ['review.failed', 'qa.failed'].includes(e.kind)).map(e => e.commit)).size
    if (rounds >= MAX_ROUNDS || count('commit') >= MAX_COMMITS) {
      await emit('development', 'flow', 'rounds.exhausted', head, `${rounds} rounds and ${count('commit')} commits without passing; a person has to look`)
      return false
    }
    await emit('development', names.development, 'stage.started', '', `attempt ${commits.length + 1}`)
    restoreGit()
    // Drops what an interrupted round left half done.
    git('checkout', '-q', '-B', `deadflow/${run.id}`, head ?? run.base)
    git('reset', '-q', '--hard'); git('clean', '-fdq')
    keepGit()
    const file = join(out, `feedback-${head}.md`), person = all.findLast(e => e.kind === 'decision.returned' && e.commit === head)
    const summary = await parts.develop(context('development', names.development), analysis,
      person ? `The person tried this version and sent it back:\n${person.note}` : head && existsSync(file) ? readFileSync(file, 'utf8') : '')
    restoreGit()
    // How the project is tested and approved is not the developer's to change.
    if (run.flow) { rmSync(join(repo, '.deadflow'), { recursive: true, force: true }); git('checkout', '-q', run.base, '--', '.deadflow') }
    git('add', '-A')
    if (!git('status', '--porcelain')) throw Error('development ended without changing anything')
    git('commit', '-q', '-m', `${analysis.summary.split('\n')[0].slice(0, 70)}\n\n${summary}`)
    await accepted('development', names.development, 'commit', git('rev-parse', 'HEAD'), summary)
    return true
  }
  // Before projects declared their flow, qa.passed also spoke for the review.
  const passed = (check: Check) => has(`${check}.passed`) || check === 'review' && !run.flow && has('qa.passed')
  const group = project.flows[analysis.type].map(s => [s].flat().filter(c => c !== 'approval')).find(g => g.some(c => !passed(c)))
  if (group) {
    if (!has('tests.weakened')) {
      const found = weaker(repo, run.base, head)
      if (found) await accepted('tests', 'flow', 'tests.weakened', head, found)
    }
    const results = await Promise.all(group.map(async (check): Promise<Verdict & { check: Check }> => {
      if (check === 'tests') {
        if (passed(check)) return { check, verdict: 'passed', report: '' }
        await emit(check, 'flow', 'stage.started', head)
        const { passed: ok, report } = await parts.verify(context(check, 'flow', head), head)
        return { check, verdict: ok ? 'passed' : 'failed', report }
      }
      // What already ended before an interruption is not paid for twice.
      const file = join(out, `${check}-${head}.json`)
      if (existsSync(file)) return { check, ...JSON.parse(readFileSync(file, 'utf8')) as Verdict }
      await emit(check, names[check], 'stage.started', head)
      const verdict = await parts[check](context(check, names[check], head), analysis, head)
      if (verdict.verdict !== 'unverified') writeFileSync(file, JSON.stringify(verdict, null, 2))
      await emit(check, names[check], `${check}.verdict`, head, `${verdict.verdict}: ${verdict.report}`)
      return { check, ...verdict }
    }))
    const titles = { tests: 'Tests', review: 'Code review', qa: 'QA' }
    const rejected = results.some(r => r.verdict === 'failed')
    // Before the events: whoever reads that it failed can already read why.
    if (rejected) writeFileSync(join(out, `feedback-${head}.md`), results.map(r => `## ${titles[r.check]}: ${r.verdict}\n${r.report}`).join('\n\n'))
    for (const r of results) if (!passed(r.check)) await accepted(r.check, 'flow', `${r.check}.${r.verdict}`, head, r.check === 'tests' ? r.report : '')
    if (!rejected && results.some(r => r.verdict === 'unverified')) throw Error('nobody could verify this commit; resume to try again')
    return true
  }
  if (!has('decision.approved')) {
    if (!has('approval.requested')) {
      await emit('approval', 'flow', 'approval.requested', head, notices(all, head))
    }
    await sleep(200, undefined, { signal: stop.signal })
    return true
  }
  // `integrated` is saved before touching anything: it is the recorded intent to deliver.
  if (!has('integrated')) { await accepted('integration', 'flow', 'integrate', head); return true }
  if (project.delivery !== 'merge') {
    if (has('pull_request.opened')) return false
    const checks = project.flows[analysis.type].flat().filter(s => s !== 'approval').join(', ')
    const settled = answers(all, head), criteria = settled.length ? settled.map(c => `- ${c.line} (${told(c)})`) : analysis.criteria.map(c => '- ' + c)
    const body = `${all.findLast(e => e.kind === 'commit')!.note}\n\nAcceptance criteria:\n${criteria.join('\n')}\n\n` +
      `Passed in DeadFlow run ${run.id}: ${checks}. Approved by a person.`
    const target = { repository: project.delivery.repository, branch: run.branch! }, title = analysis.summary.split('\n')[0].slice(0, 70)
    const prepared = all.findLast(e => e.kind === 'pull_request.prepared' && e.commit === head)?.note
    // Saved before anything is published: it is the only proof of which commit is this run's.
    if (!prepared) { await accepted('integration', 'flow', 'pull_request.prepared', head, prepare(dir, run.id, run.base, head, target, title, body)); return true }
    // The engine syncs each line after writing it, so one that can be read, also by a resumed run, may not be on disk yet.
    const saved = openSync(log, 'r')
    try { fsyncSync(saved) } finally { closeSync(saved) }
    await emit('integration', 'flow', 'pull_request.opened', head, pullRequest(dir, run.id, prepared, target, title, body))
    return true
  }
  if (!has('merged')) {
    if (run.source) {
      // It is a branch of the person's repository: they can have moved or deleted it since. What it holds may be theirs, so it is not put back here.
      const branch = `refs/heads/deadflow/${run.id}`
      let found = ''
      try { found = git('show-ref', '--verify', '--hash', branch) } catch { /* it does not exist */ }
      if (found !== head) throw Error(`the branch deadflow/${run.id} ${found ? `is at ${found}` : 'does not exist'}, and the approved commit is ${head}; ` +
        `keep what you need from it in another branch, put it back with git -C '${run.source}' update-ref ${branch} ${head} and resume`)
    }
    // The branch already holds it. Merging that into the person's own is theirs: they may have it open with changes.
    if (!run.source && git('rev-parse', 'main') !== head) git('update-ref', 'refs/heads/main', head, run.base)
    await emit('integration', 'flow', 'merged', head, run.source ? `the branch deadflow/${run.id}` : 'main of the working copy only')
    return true
  }
  return false
}

try {
  while (await step());
  tidy(dir, events().some(e => e.kind === 'merged'))
  process.exit(0)
} catch (error) {
  if (!stop.signal.aborted) await emit('run', 'flow', 'error', '', String(error)).catch(() => {})
  stop.abort()
  setTimeout(() => process.exit(1), 100)
}
