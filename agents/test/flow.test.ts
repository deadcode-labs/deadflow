import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { quiet, git, patience, source as createSource } from './source.ts'

type Event = { kind: string, commit: string, stage: string, by: string, note: string }
function setup(fake: string, delay = 5, more: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deadflow-flow-')), source = createSource(root)
  const env = { ...process.env, DEADFLOW_RUNS: root, DEADFLOW_PARTS: join(import.meta.dirname, 'fake.ts'), DEADFLOW_HOOK: quiet, FAKE: fake, FAKE_DELAY: String(delay), ...more }
  let id = ''
  const cli = (...args: string[]) => {
    const p = spawn('node', [join(import.meta.dirname, '../run.ts'), ...args], { env, stdio: ['ignore', 'pipe', 'inherit'] })
    p.stdout.on('data', d => { id ||= String(d).trim() })
    return new Promise<number | null>(r => p.on('close', r))
  }
  const file = (name: string) => join(root, id, name)
  const read = (name: string) => id && existsSync(file(name)) ? readFileSync(file(name), 'utf8') : ''
  const events = (): Event[] => read('events.jsonl').split('\n').slice(0, -1).map(l => JSON.parse(l))
  // A failed assertion must not leave an engine waiting for a person.
  after(() => { if (id && existsSync(join(root, id))) writeFileSync(file('events.jsonl.cancel'), '') })
  return { root, source, cli, open: (existing: string) => { id = existing }, file, read, events, id: () => id,
    calls: (name: string) => read('calls.txt').split('\n').filter(l => l === name).length,
    async until(kind: string, times = 1) {
      for (const end = Date.now() + patience; Date.now() < end; await sleep(10))
        if (events().filter(e => e.kind === kind).length >= times) return events().findLast(e => e.kind === kind)!
      assert.fail(`never saw ${kind}: ${events().map(e => e.kind)}`)
    } }
}

describe('flow', { concurrency: 5 }, () => {
  it('returns failures with their evidence and merges only what a person approved', async () => {
    const t = setup('tests:failed,qa:failed')
    const before = git(t.source, 'rev-parse', 'HEAD')
    const run = t.cli('new', t.source, 'fix')
    const { commit } = await t.until('approval.requested')
    assert.match(git(t.source, 'worktree', 'list'), new RegExp(`/${t.id()}/repo `))
    await t.cli('approve', t.id(), commit)
    assert.equal(await run, 0)
    assert.equal(git(t.source, 'rev-parse', `deadflow/${t.id()}`), commit)
    assert.equal(git(t.source, 'rev-parse', 'HEAD'), before, 'merging is left to the person')
    assert.equal(git(t.source, 'status', '--porcelain'), '')
    assert.equal(git(t.source, 'worktree', 'list').split('\n').length, 1)
    assert.ok(!existsSync(t.file('repo')))
    const work = git(t.source, 'show', `${commit}:work.txt`).split('\n')
    assert.equal(work.length, 3)
    assert.match(work[1], /tests say failed/)
    assert.match(work[2], /review says passed.*qa says failed/)
    const kinds = t.events().map(e => e.kind).filter(k => /^(qa|review|tests|decision|integrated|merged|commit|run)\b/.test(k) && !k.endsWith('.verdict'))
    assert.deepEqual(kinds, ['run.created', 'commit', 'tests.failed', 'commit', 'tests.passed', 'review.passed', 'qa.failed', 'commit',
      'tests.passed', 'review.passed', 'qa.passed', 'decision.approved', 'integrated', 'merged', 'run.finished'])
  })

  it('two runs at once in the same repository do not get in each other\'s way, nor in the person\'s', async () => {
    const one = setup(''), root = mkdtempSync(join(tmpdir(), 'deadflow-flow-')), two = setup('tests:failed', 5, { DEADFLOW_RUNS: root })
    const before = git(one.source, 'rev-parse', 'HEAD')
    writeFileSync(join(one.source, 'mine.txt'), 'not committed\n')
    const runs = [one.cli('new', one.source, 'fix'), two.cli('new', one.source, 'another')]
    const other = (kind: string) => {
      const log = join(root, two.id(), 'events.jsonl')
      return two.id() && existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l) as Event).findLast(e => e.kind === kind)?.commit : undefined
    }
    after(() => { if (two.id()) writeFileSync(join(root, two.id(), 'events.jsonl.cancel'), '') })
    const first = (await one.until('approval.requested')).commit
    for (const end = Date.now() + patience; !other('approval.requested') && Date.now() < end;) await sleep(10)
    const second = other('approval.requested')!
    assert.equal(git(one.source, 'worktree', 'list').split('\n').length, 3)
    await Promise.all([one.cli('approve', one.id(), first), two.cli('approve', two.id(), second)])
    assert.deepEqual(await Promise.all(runs), [0, 0])
    assert.deepEqual([git(one.source, 'rev-parse', `deadflow/${one.id()}`), git(one.source, 'rev-parse', `deadflow/${two.id()}`)], [first, second])
    assert.equal(git(one.source, 'worktree', 'list').split('\n').length, 1)
    assert.equal(git(one.source, 'rev-parse', 'HEAD'), before)
    assert.equal(git(one.source, 'status', '--porcelain'), '?? mine.txt')
  })

  it('a person can send it back with a reason, and the next version starts over', async () => {
    const t = setup('')
    const run = t.cli('new', t.source, 'fix')
    const first = (await t.until('approval.requested')).commit
    await t.cli('return', t.id(), first, 'the list\njumps')
    const second = (await t.until('approval.requested', 2)).commit
    assert.notEqual(second, first)
    const back = t.events().find(e => e.kind === 'decision.returned')!
    assert.deepEqual([back.by, back.commit, back.note], ['person', first, 'the list\njumps'])
    await t.cli('approve', t.id(), first)
    await t.until('decision.refused')
    await t.cli('approve', t.id(), second)
    assert.equal(await run, 0)
    assert.match(git(t.source, 'show', `${second}:work.txt`), /sent it back: the list jumps/)
    assert.deepEqual(['develop', 'tests', 'review', 'qa'].map(t.calls), [2, 2, 2, 2])
  })

  for (const how of ['git', 'git-stops'])
  it(`nothing development leaves in Git runs or stays (${how})`, async () => {
    const t = setup(`develop:${how}`)
    for (const [key, value] of [['filter.own.clean', './filter.sh'], ['filter.own.smudge', './filter.sh'], ['filter.own.required', 'true'], ['core.fsmonitor', './monitor.sh'], ['core.hooksPath', 'hooks'],
      ['hook.own.command', './filter.sh'], ['hook.own.event', 'pre-commit']])
      git(t.source, 'config', key, value)
    let run = t.cli('new', t.source, 'fix')
    if (how === 'git-stops') { await run; run = t.cli('resume', t.id()) }
    const { commit } = await t.until('approval.requested')
    assert.equal(t.read('ran.txt'), '')
    assert.match(t.read('repo/.git'), /^gitdir: /)
    assert.doesNotMatch(readFileSync(join(t.source, '.git/config'), 'utf8'), /ran\.txt/)
    // What the inner repository held is part of the change like any other file, or was dropped with the unfinished round.
    assert.equal(git(t.file('repo'), 'ls-tree', '-r', '--name-only', commit, 'inner'), how === 'git' ? 'inner/b.txt' : '')
    assert.ok(!existsSync(t.file('git')))
    await t.cli('approve', t.id(), commit)
    assert.equal(await run, 0)
  })

  for (const [fake, commits] of [['qa:failed,review:passed,review:failed,qa:passed,tests:failed,qa:failed', 4], ['tests:failed,'.repeat(9), 6]] as const)
  it(`stops when the rounds run out, after ${commits} commits`, async () => {
    const t = setup(fake)
    assert.equal(await t.cli('new', t.source, 'fix'), 0)
    assert.equal(t.calls('develop'), commits)
    assert.ok(t.events().some(e => e.kind === 'rounds.exhausted'))
    assert.ok(!t.events().some(e => e.kind === 'approval.requested'))
    assert.equal(git(t.source, 'branch', '--format=%(refname:short)'), 'main')
    assert.equal(git(t.source, 'rev-parse', `refs/deadflow/${t.id()}`), t.events().findLast(e => e.kind === 'commit')!.commit)
  })

  it('"could not verify" is not a pass, uses no round, and only that check is repeated', async () => {
    const t = setup('qa:unverified')
    assert.equal(await t.cli('new', t.source, 'fix'), 0)
    assert.equal(t.events().at(-1)!.kind, 'attempt.failed')
    assert.ok(!t.events().some(e => ['qa.passed', 'approval.requested'].includes(e.kind)))
    const again = t.cli('resume', t.id())
    const { commit } = await t.until('approval.requested')
    await t.cli('approve', t.id(), commit)
    assert.equal(await again, 0)
    assert.deepEqual(['develop', 'review', 'qa'].map(t.calls), [1, 1, 2])
  })

  it('what was noticed in an earlier version reaches the person, and the tester who has to repeat it', async () => {
    const long = 'w'.repeat(3000), t = setup('review:failed,qa:unverified', 5, { FAKE_NEARBY: long })
    const run = t.cli('new', t.source, 'fix')
    const { commit, note } = await t.until('approval.requested')
    const old = t.events().find(e => e.kind === 'commit')!.commit.slice(0, 8)
    assert.deepEqual(note.split('\n'), ['NEARBY: review always', `NEARBY: review 2 ${long}`, 'NEARBY: qa always', `NEARBY: qa 2 ${long}`,
      `EARLIER VERSION ${old}, review: NEARBY: review 1 ${long}`, `EARLIER VERSION ${old}, qa: FINDING: qa defect 1`, `EARLIER VERSION ${old}, qa: NEARBY: qa 1 ${long}`])
    assert.equal(t.read('qa-earlier.txt'), `<>\n<Version ${old}, unverified\nFINDING: qa defect 1\nNEARBY: qa always\nNEARBY: qa 1 ${long}>\n`)
    await t.cli('approve', t.id(), commit)
    assert.equal(await run, 0)
  })

  it('a note too long for the log says it was cut', async () => {
    const t = setup('', 5, { FAKE_NEARBY: 'w'.repeat(30_000) })
    void t.cli('new', t.source, 'fix')
    assert.match((await t.until('review.verdict')).note, /w\n\[cut here: it was longer\]$/)
  })

  it('each type of request goes through its own checks, in its order', async () => {
    const task = setup('', 5, { FAKE_TYPE: 'task' }), feature = setup('review:failed,tests:failed', 5, { FAKE_TYPE: 'feature' })
    await Promise.all([task, feature].map(async t => {
      const run = t.cli('new', t.source, 'do')
      const { commit } = await t.until('approval.requested')
      await t.cli('approve', t.id(), commit)
      assert.equal(await run, 0)
      assert.equal(t.events().at(-1)!.kind, 'run.finished')
    }))
    const checks = (t: typeof task) => t.read('calls.txt').trim().split('\n').slice(1)
    assert.deepEqual(checks(task), ['develop', 'tests', 'review'])
    // What comes after a check that failed is not spent on that version.
    assert.deepEqual(checks(feature), ['develop', 'review', 'develop', 'review', 'tests', 'develop', 'review', 'tests', 'qa'])
  })

  it('development cannot change how its work is judged', async () => {
    const t = setup('develop:meddles')
    const run = t.cli('new', t.source, 'fix')
    const { commit } = await t.until('approval.requested')
    assert.equal(git(t.file('repo'), 'diff', '--name-only', 'main', commit), 'work.txt')
    await t.cli('approve', t.id(), commit)
    assert.equal(await run, 0)
  })

  it('a run from before projects declared their flow can still be decided', async () => {
    const t = setup('')
    const id = 'old', dir = join(t.root, id), repo = join(dir, 'repo'), base = git(t.source, 'rev-parse', 'HEAD')
    execFileSync('git', ['clone', '-q', t.source, repo])
    git(repo, 'checkout', '-qb', 'deadflow/old'); writeFileSync(join(repo, 'work.txt'), 'done\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'work')
    const commit = git(repo, 'rev-parse', 'HEAD')
    mkdirSync(join(dir, 'out'))
    writeFileSync(join(dir, 'out/analysis.json'), JSON.stringify({ type: 'bug', size: 'small', summary: 'Fix it', plan: [], criteria: [] }))
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ id, request: 'fix', base, parts: join(import.meta.dirname, 'fake.ts') }))
    writeFileSync(join(dir, 'events.jsonl'), [['run', 'engine', 'run.created', ''], ['analysis', 'A', 'analysis.done', ''], ['development', 'A', 'commit', commit],
      ['tests', 'flow', 'tests.passed', commit], ['qa', 'flow', 'qa.passed', commit], ['approval', 'flow', 'approval.requested', commit], ['run', 'engine', 'attempt.failed', '']]
      .map(([stage, by, kind, commit], i) => JSON.stringify({ seq: i + 1, at_ms: 1, run: id, attempt: 1, agent_n: by === 'engine' ? 0 : i, stage, by, kind, commit, note: '' }) + '\n').join(''))
    t.open(id)
    const run = t.cli('resume', id)
    await t.cli('approve', id, commit)
    assert.equal(await run, 0)
    assert.equal(git(repo, 'rev-parse', 'main'), commit)
    assert.equal(t.read('calls.txt'), '', 'nothing is paid for again')
  })

  it('the criteria are frozen, and a run whose analysis changed does not go on', async () => {
    const t = setup('develop:nothing', 5, { FAKE_CRITERIA: '["the list\\nstays"]' })
    await t.cli('new', t.source, 'fix')
    const kinds = t.events().map(e => e.kind)
    assert.ok(kinds.indexOf('criteria.frozen') < kinds.indexOf('analysis.done'))
    assert.match(t.events().find(e => e.kind === 'criteria.frozen')!.note, /^[0-9a-f]{64}\nAC-1: the list stays$/)
    const analysis = t.read('out/analysis.json')
    writeFileSync(t.file('out/analysis.json'), analysis.replace('stays', 'jumps'))
    await t.cli('resume', t.id())
    assert.match(t.events().findLast(e => e.kind === 'error')!.note, /not the analysis this run froze/)
    assert.equal(t.calls('develop'), 1)
    writeFileSync(t.file('out/analysis.json'), analysis)
    const run = t.cli('resume', t.id())
    await t.cli('approve', t.id(), (await t.until('approval.requested')).commit)
    assert.equal(await run, 0)
  })

  it('the person is told which criteria nobody saw met', async () => {
    const t = setup('', 5, { FAKE_CRITERIA: '["one","two","three","four"]', FAKE_REVIEW: 'MET: AC-1: read\nNOT SEEN: AC-3: no', FAKE_QA: 'NOT SEEN: AC-1: no\nMET: AC-2: tried' })
    const run = t.cli('new', t.source, 'fix')
    const { commit, note } = await t.until('approval.requested')
    assert.equal(note, 'NOBODY SAW IT MET: AC-3: three\nNOBODY SAW IT MET: AC-4: four')
    await t.cli('approve', t.id(), commit)
    assert.equal(await run, 0)
  })

  it('existing tests that say less reach the reviewer and the person, and reject nothing', async () => {
    const t = setup('develop:weakens')
    writeFileSync(join(t.source, 'a.test.ts'), "test('a', () => { assert.equal(1 + 1, 2) })\n")
    git(t.source, 'add', '-A'); git(t.source, 'commit', '-qm', 'a test')
    const run = t.cli('new', t.source, 'fix')
    const { commit, note } = await t.until('approval.requested')
    const weaker = 'WEAKER TESTS: a.test.ts: 1 fewer assertion'
    assert.equal(note, weaker)
    assert.equal(t.read('review-weaker.txt'), `<${weaker}>\n`)
    assert.equal(t.events().filter(e => e.kind === 'tests.weakened').length, 1)
    await t.cli('approve', t.id(), commit)
    assert.equal(await run, 0)
  })

  it('development that changes nothing is a failure of the attempt', async () => {
    const t = setup('develop:nothing')
    await t.cli('new', t.source, 'fix')
    assert.match((await t.until('error')).note, /without changing/)
    assert.ok(!t.events().some(e => e.kind === 'commit'))
  })

  for (const [stage, times] of [['analysis', 1], ['development', 1], ['tests', 1], ['qa', 1]] as const)
    it(`goes on after the engine is killed in ${stage}`, async () => {
      const t = setup('', 300)
      const run = t.cli('new', t.source, 'fix')
      while (!t.events().some(e => e.kind === 'stage.started' && e.stage === stage)) await sleep(10)
      const engine = execFileSync('pgrep', ['-f', `build/deadflow ${t.file('events.jsonl')}`], { encoding: 'utf8' }).trim()
      process.kill(Number(engine), 'SIGKILL')
      await run
      const again = t.cli('resume', t.id())
      const { commit } = await t.until('approval.requested', times)
      await t.cli('approve', t.id(), commit)
      assert.equal(await again, 0)
      assert.equal(t.events().filter(e => e.kind === 'commit').length, 1)
      assert.deepEqual(git(t.source, 'ls-tree', '--name-only', commit).split('\n'), ['.deadflow', 'a.txt', 'work.txt'])
      assert.equal(t.events().at(-1)!.kind, 'run.finished')
    })

  it('does not deliver a branch that was moved or deleted, and goes on once it is put back', async () => {
    const t = setup('')
    const run = t.cli('new', t.source, 'fix')
    const { commit } = await t.until('approval.requested')
    const branch = `refs/heads/deadflow/${t.id()}`, now = () => git(t.source, 'for-each-ref', '--format=%(objectname)', branch)
    const stopped = (found: string, at: string) => {
      assert.equal(t.events().at(-1)!.kind, 'attempt.failed')
      assert.ok(!t.events().some(e => e.kind === 'merged'))
      const { note } = t.events().findLast(e => e.kind === 'error')!
      assert.ok(note.includes(`the approved commit is ${commit}`), note)
      assert.ok(note.includes(found), note)
      assert.equal(now(), at, 'the branch is left as the person had it')
    }
    const other = git(t.source, 'commit-tree', `${commit}^{tree}`, '-p', commit, '-m', 'mine')
    git(t.source, 'update-ref', branch, other)
    // A tag with the same name does not stand for the branch.
    git(t.source, 'tag', `deadflow/${t.id()}`, commit)
    const calls = t.read('calls.txt')
    await t.cli('approve', t.id(), commit)
    await run
    stopped(`is at ${other}`, other)
    // By now `integrated` is saved: resuming looks at the branch again.
    git(t.source, 'update-ref', '-d', branch)
    await t.cli('resume', t.id())
    stopped('does not exist', '')
    git(t.source, 'update-ref', branch, commit)
    assert.equal(await t.cli('resume', t.id()), 0)
    assert.deepEqual(t.events().slice(-2).map(e => e.kind), ['merged', 'run.finished'])
    assert.equal(now(), commit)
    assert.equal(t.read('calls.txt'), calls, 'nothing is paid for again')
    assert.equal(t.events().filter(e => e.kind === 'approval.requested').length, 1)
  })
})
