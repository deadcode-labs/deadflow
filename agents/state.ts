// What a run is doing, read from its log, and what a person can answer. The command and the MCP server share it.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { answers, told } from './criteria.ts'
import type { Run } from './flow.ts'
import { notices, type Event } from './notices.ts'
import { answer, create, root, start, tidy } from './run.ts'

// Notes come from models and from the project's own output: they must not be able to move the cursor or hide text.
export const clean = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '')
export const log = (id: string) => join(root, id, 'events.jsonl')
export const events = (id: string): Event[] => existsSync(log(id)) ? readFileSync(log(id), 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l)) : []
export const saved = (id: string): Run => JSON.parse(readFileSync(join(root, id, 'run.json'), 'utf8'))
/** Where Git has the versions of a run, also after its worktree is gone. */
export const repository = (id: string) => saved(id).source ?? join(root, id, 'repo')
/** The engine keeps its log open for as long as it lives. */
export const running = (id: string) => spawnSync('/usr/sbin/lsof', ['-t', '-a', '-c', 'deadflow', '--', log(id)]).stdout.length > 0

export function state(id: string): { name: string, all: Event[], commit: string, ended: boolean } {
  const all = events(id), last = all.at(-1)?.kind
  const commit = all.findLast(e => e.kind === 'commit')?.commit ?? ''
  const has = (kind: string) => all.some(e => e.kind === kind && e.commit === commit)
  const name = last === 'run.cancelled' ? 'cancelled'
    : last === 'run.finished' ? has('merged') || has('pull_request.opened') ? 'done' : 'gave_up'
    : commit && has('approval.requested') && !has('decision.approved') && !has('decision.returned') ? 'waiting_for_person'
    : running(id) ? 'working' : 'stopped'
  // The engine can save its last events and leave between the two looks. Once it is gone the log no longer changes.
  if (name === 'stopped' && events(id).length > all.length) return state(id)
  return { name, all, commit, ended: ['cancelled', 'done', 'gave_up'].includes(name) }
}

export function describe(id: string) {
  const { name, all, commit, ended } = state(id)
  const note = (kind: string, of = commit) => all.findLast(e => e.kind === kind && e.commit === of)?.note
  // Why each earlier version went back: only what was wrong, not everything that was seen.
  const rejected = all.filter(e => e.commit !== commit && (['tests.failed', 'decision.returned'].includes(e.kind) || /\.verdict$/.test(e.kind) && e.note.startsWith('failed')))
    .map(e => `${e.commit.slice(0, 8)} ${e.kind === 'decision.returned' ? 'person' : e.stage}: ${e.note.split(/\n(?:MET|SEEN): /)[0].slice(0, 600)}`)
  const alive = !ended && running(id)
  const cli = `node ${join(import.meta.dirname, 'cli.ts')}`
  const delivery = saved(id).flow?.delivery, target = typeof delivery === 'object' ? delivery : undefined
  const folder = join(root, id, 'apps', commit.slice(0, 8))
  const app = commit && existsSync(folder) ? readdirSync(folder).find(f => f.endsWith('.app')) : undefined
  return {
    id, request: saved(id).request, checks: all.find(e => e.kind === 'flow.required')?.note, state: name, engine_running: alive,
    stage: all.findLast(e => e.kind === 'stage.started')?.stage, analysis: note('analysis.done', ''),
    versions: all.filter(e => e.kind === 'commit').length, commit: commit || undefined, change: note('commit'), rejected_before: rejected,
    criteria: answers(all, commit).map(c => commit ? `${c.line} (${told(c)})` : c.line),
    tests: note('tests.failed') ?? note('tests.passed'), review: note('review.verdict'), qa: note('qa.verdict'),
    ...(name === 'waiting_for_person' ? {
      know_before_deciding: notices(all, commit) || undefined, app: app && join(folder, app),
      see_the_change: `git -C '${repository(id)}' diff ${saved(id).base} ${commit}`,
      approving: target ? `opens a pull request into ${saved(id).branch} of ${target.repository}` : saved(id).source ? `leaves it in the branch deadflow/${id} of ${repository(id)}, for you to merge` : 'merges it into main of the working copy only',
      for_the_person: `Only the person can approve, in their own terminal. Show them this and never run it: ${cli} approve ${id} ${commit}`
    } : {}),
    ...(name === 'done' ? { result: note('pull_request.opened') ? `approved; pull request: ${note('pull_request.opened')}` : saved(id).source
      ? `approved; it is in the branch deadflow/${id}. To bring it into yours: git -C '${repository(id)}' merge deadflow/${id}` : `approved and merged into main of ${repository(id)}; the original repository was not touched` } : {}),
    ...(name === 'gave_up' ? { result: note('rounds.exhausted') } : {}),
    ...(name === 'stopped' ? { error: all.findLast(e => e.kind === 'error')?.note ?? all.at(-1)?.note, to_continue: `${cli} resume ${id}` } : {})
  }
}

export function known(id: string) {
  if (!/^[a-z0-9]+$/.test(id) || !existsSync(join(root, id, 'run.json'))) throw Error(`there is no run ${id}`)
  return state(id)
}
/** Starts an engine if none is alive and waits for it to save one of these kinds after what was already there. */
async function outcome(id: string, before: number, kinds: string[]) {
  if (!running(id)) start(id, true)
  for (const end = Date.now() + 15_000; Date.now() < end; await sleep(50)) {
    const found = events(id).slice(before).find(e => kinds.includes(e.kind))
    if (found) return found
  }
  throw Error(`the engine did not answer in 15 s; see ${join(root, id, 'engine.log')}`)
}

/** Every run, the newest first. */
export function runs() {
  const time = (id: string): number => existsSync(log(id)) ? JSON.parse(readFileSync(log(id), 'utf8').split('\n')[0] || '{}').at_ms ?? 0 : 0
  return existsSync(root) ? readdirSync(root).filter(d => existsSync(join(root, d, 'run.json'))).sort((a, b) => time(b) - time(a)) : []
}
export async function ask(repo: string, request: string) {
  const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const from = `${git('rev-parse', '--abbrev-ref', 'HEAD')} at ${git('rev-parse', '--short', 'HEAD')}`
  const dirty = git('status', '--porcelain') !== ''
  const id = create(repo, request)
  await outcome(id, 0, ['run.created'])
  return { id, from, ...(dirty ? { warning: 'The repository has uncommitted changes; the run does not include them.' } : {}) }
}
/** Approves or returns the version that waits, only if it is still the one the person was shown. */
export async function decide(id: string, commit: string, reason?: string) {
  const now = known(id), sent = reason === undefined ? 'approved' : 'returned'
  if (now.name !== 'waiting_for_person') throw Error(`run ${id} is ${now.name}; only a version that waits for the person can be ${sent}`)
  if (commit !== now.commit) throw Error(`the version waiting is ${now.commit}, not ${commit}`)
  if (reason === undefined) answer(id, 'approve', commit)
  else answer(id, 'return', `${commit}\n${reason}\n`)
  const { kind, note } = await outcome(id, now.all.length, [`decision.${sent}`, 'decision.refused'])
  if (kind === 'decision.refused') throw Error(`the engine refused it: ${note}`)
  return note
}
export async function cancel(id: string) {
  const now = known(id)
  if (now.ended) throw Error(`run ${id} already ended: ${now.name}`)
  answer(id, 'cancel', '')
  const { kind } = await outcome(id, now.all.length, ['run.cancelled', 'run.finished'])
  if (kind !== 'run.cancelled') throw Error(`run ${id} ended before it could be cancelled`)
  tidy(join(root, id))
}
export async function resume(id: string) {
  const now = known(id)
  if (now.ended) throw Error(`run ${id} already ended: ${now.name}`)
  if (running(id)) throw Error(`run ${id} is already going`)
  await outcome(id, now.all.length, ['attempt.resumed'])
}
