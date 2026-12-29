// GitHub is a local bare repository here, and gh a script that remembers what it was asked. Nothing leaves this computer.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { prepare, pullRequest } from '../deliver.ts'
import { quiet, flow, git, patience, source } from './source.ts'

const commitFile = (repo: string, file: string, text: string) => { writeFileSync(join(repo, file), text); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', file) }
/** A project whose code is on GitHub and whose .deadflow is only here. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'deadflow-deliver-')), repo = source(root, null), github = join(root, 'github.git'), bin = join(root, 'bin'), runs = join(root, 'runs')
  git(root, 'clone', '-q', '--bare', repo, github)
  mkdirSync(join(repo, '.deadflow')); writeFileSync(join(repo, '.deadflow/qa.md'), 'Try it.\n')
  commitFile(repo, '.deadflow/flow.json', JSON.stringify({ ...flow, delivery: { kind: 'pull-request', repository: 'nobody/test' } }))
  mkdirSync(bin)
  // The file `pull` is the pull request, whose SHA is wherever its branch is. The files down, unopened and broken say how gh fails.
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
cd '${root}'
echo "$@" >> asked
case "$2" in
  list) [ -f down ] && exit 1
    if [ -f pull ]; then sed "s/TIP/$(git --git-dir github.git rev-parse -q --verify "refs/heads/$6")/" pull; else echo '[]'; fi ;;
  create) [ -f unopened ] && exit 1
    echo '[{"url":"https://example.invalid/pull/1","state":"OPEN","isCrossRepository":false,"headRefName":"'"$8"'","baseRefName":"'"$6"'","headRefOid":"TIP"}]' > pull
    [ -f broken ] && exit 1; echo https://example.invalid/pull/1 ;;
esac
`)
  chmodSync(join(bin, 'gh'), 0o755)
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, DEADFLOW_RUNS: runs, DEADFLOW_PARTS: join(import.meta.dirname, 'fake.ts'), DEADFLOW_HOOK: quiet, FAKE: '',
    FAKE_CRITERIA: '["it stays","it is fast"]', FAKE_REVIEW: 'MET: AC-1: read', FAKE_QA: 'MET: AC-1: tried',
    // Waiting for the disk here would slow down the suites that run at the same time.
    GIT_TEST_FSYNC: 'false',
    GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: `url.${github}.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/nobody/test.git',
    GIT_CONFIG_KEY_1: 'user.name', GIT_CONFIG_VALUE_1: 'Person', GIT_CONFIG_KEY_2: 'user.email', GIT_CONFIG_VALUE_2: 'p@example.invalid' }
  const cli = (...args: string[]) => {
    const p = spawn('node', [join(import.meta.dirname, '../run.ts'), ...args], { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let errors = ''
    p.stderr.on('data', d => { errors += d })
    return new Promise<{ code: number | null, errors: string }>(r => p.on('close', code => r({ code, errors })))
  }
  const id = () => existsSync(runs) ? readdirSync(runs)[0] : undefined
  const events = () => { const log = join(runs, id() ?? '-', 'events.jsonl'); return existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l)) : [] }
  after(() => { if (id()) writeFileSync(join(runs, id()!, 'events.jsonl.cancel'), '') })
  const until = async (kind: string) => {
    for (const end = Date.now() + patience; Date.now() < end; await sleep(10)) { const e = events().find(e => e.kind === kind); if (e) return e }
    assert.fail(`never saw ${kind}: ${events().map(e => e.kind)}`)
  }
  return { root, repo, github, env, cli, id, events, until, asked: () => existsSync(join(root, 'asked')) ? readFileSync(join(root, 'asked'), 'utf8') : '' }
}
type Setup = ReturnType<typeof setup>
const fails = (how: 'down' | 'unopened' | 'broken') => (t: Setup) => writeFileSync(join(t.root, how), '')
const url = 'https://example.invalid/pull/1'

/** A run as it is right after a person approved it, written here because its earlier stages are not what is tested. */
function approved(t: Setup) {
  const id = 'approved', dir = join(t.root, 'runs', id), work = join(dir, 'repo'), base = git(t.repo, 'rev-parse', 'HEAD')
  mkdirSync(join(dir, 'out'), { recursive: true })
  git(t.repo, 'worktree', 'add', '-q', '-b', `deadflow/${id}`, work)
  commitFile(work, 'work.txt', 'done\n')
  const commit = git(work, 'rev-parse', 'HEAD')
  writeFileSync(join(dir, 'out/analysis.json'), JSON.stringify({ type: 'bug', size: 'small', summary: 'Fix it', plan: [], criteria: [] }))
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ id, request: 'fix', source: t.repo, base, branch: 'main', parts: t.env.DEADFLOW_PARTS,
    flow: JSON.parse(readFileSync(join(t.repo, '.deadflow/flow.json'), 'utf8')) }))
  writeFileSync(join(dir, 'events.jsonl'), [['run', 'engine', 'run.created', ''], ['analysis', 'A', 'analysis.done', ''], ['analysis', 'flow', 'flow.required', '', 'tests,review,qa'],
    ['development', 'A', 'commit', commit, 'done'], ['tests', 'flow', 'tests.passed', commit], ['review', 'flow', 'review.passed', commit], ['qa', 'flow', 'qa.passed', commit],
    ['approval', 'flow', 'approval.requested', commit], ['approval', 'person', 'decision.approved', commit]]
    .map(([stage, by, kind, commit, note = ''], i) => JSON.stringify({ seq: i + 1, at_ms: 1, run: id, attempt: 1, agent_n: ['engine', 'person'].includes(by) ? 0 : i, stage, by, kind, commit, note }) + '\n').join(''))
  return commit
}

/** An approved run, and what GitHub has of it. */
function delivery() {
  const t = setup(), start = git(t.github, 'rev-parse', 'main'), commit = approved(t), pull = join(t.root, 'pull'), branch = `deadflow/${t.id()}`
  return { ...t, start, commit, pull, branch,
    published: () => [git(t.github, 'for-each-ref'), existsSync(pull) ? readFileSync(pull, 'utf8') : ''],
    creates: () => t.asked().match(/^pr create/gm)?.length ?? 0,
    tip: () => git(t.github, 'rev-parse', branch),
    /** GitHub works again. */
    repair() { for (const how of ['down', 'unopened', 'broken']) rmSync(join(t.root, how), { force: true }) },
    /** Another Git identity, and a base branch that moved on. */
    timePasses() {
      t.env.GIT_CONFIG_VALUE_1 = 'Somebody else'; t.env.GIT_CONFIG_VALUE_2 = 'other@example.invalid'
      git(t.github, 'update-ref', 'refs/heads/main', git(t.github, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'later'))
    } }
}

/** Its delivery without the engine: each resumed run starts several programs, and slows down the suites that run at the same time and wait with a limit.
 * What only the log can show is tested with `interrupted`. */
function direct() {
  const t = delivery(), id = t.id()!, dir = join(t.root, 'runs', id), base = git(t.repo, 'rev-parse', 'HEAD'), target = { repository: 'nobody/test', branch: 'main' }
  // The delivery uses the environment of its process. These tests run one by one, and each one sets its own.
  const here = () => { Object.assign(process.env, t.env) }
  const made = () => { here(); return prepare(dir, id, base, t.commit, target, 'Fix it', 'done') }
  const open = (prepared: string) => { here(); return pullRequest(dir, id, prepared, target, 'Fix it', 'done') }
  return { ...t, dir, prepare: made, open,
    /** Prepares it, and GitHub fails while it is opened. */
    cut(how: 'unopened' | 'broken') {
      const prepared = made()
      fails(how)(t)
      assert.throws(() => open(prepared), /gh pr create/)
      t.repair()
      return prepared
    },
    /** It says why it stops, without touching GitHub. */
    stops(does: () => string, ...why: RegExp[]) {
      const before = t.published(), asked = t.creates()
      assert.throws(does, (e: Error) => { for (const reason of why) assert.match(e.message, reason); return true })
      assert.deepEqual(t.published(), before); assert.equal(t.creates(), asked)
    } }
}

/** A run whose delivery was interrupted right after opening its pull request. */
async function interrupted() {
  const t = delivery(), { commit, published, creates, branch } = t
  fails('broken')(t)
  await t.cli('resume', t.id()!)
  assert.equal(t.events().at(-1).kind, 'attempt.failed')
  t.repair()
  const log = join(t.root, 'runs', t.id()!, 'events.jsonl')
  const notes = (kind: string): string[] => t.events().filter(e => e.kind === kind && e.commit === commit).map(e => e.note)
  return { ...t, notes,
    /** Leaves the log as if the engine had died right after saving this event. */
    cutAfter(kind: string) {
      const lines = readFileSync(log, 'utf8').split('\n')
      writeFileSync(log, lines.slice(0, lines.findIndex(l => l && JSON.parse(l).kind === kind) + 1).join('\n') + '\n')
    },
    /** Resuming stops again and says why, without touching GitHub or the approval. */
    async blocked(...why: RegExp[]) {
      const before = published(), asked = creates(), seen = t.events().length
      await t.cli('resume', t.id()!)
      const now = t.events().slice(seen)
      assert.deepEqual(now.map(e => e.kind), ['attempt.resumed', 'error', 'attempt.failed'])
      for (const reason of why) assert.match(now[1].note, reason)
      assert.deepEqual(published(), before); assert.equal(creates(), asked)
      assert.deepEqual(notes('pull_request.opened'), []); assert.equal(notes('decision.approved').length, 1)
    },
    async delivered() {
      await t.cli('resume', t.id()!)
      assert.equal(t.events().at(-1).kind, 'run.finished')
      assert.deepEqual(notes('pull_request.opened'), [url])
      assert.deepEqual(notes('pull_request.prepared'), [git(t.github, 'rev-parse', branch)])
      assert.equal(notes('decision.approved').length, 1)
    } }
}

describe('delivery', () => {
  it('approving opens one pull request with exactly the approved files, even if it was interrupted', async () => {
    const t = setup(), start = git(t.github, 'rev-parse', 'main'), local = git(t.repo, 'rev-parse', 'HEAD')
    writeFileSync(join(t.root, 'broken'), '')
    const run = t.cli('new', t.repo, 'fix')
    const { commit } = await t.until('approval.requested')
    assert.equal(git(t.github, 'branch', '--format=%(refname:short)'), 'main', 'nothing is published before a person approves')
    assert.equal(t.asked(), '')
    await t.cli('approve', t.id()!, commit)
    assert.equal((await run).code, 0)
    assert.equal(t.events().at(-1).kind, 'attempt.failed')
    assert.equal((await t.cli('resume', t.id()!)).code, 0)
    const opened = t.events().filter(e => e.kind === 'pull_request.opened')
    assert.deepEqual(opened.map(e => [e.commit, e.note]), [[commit, 'https://example.invalid/pull/1']])
    assert.equal(t.asked().match(/^pr create/gm)?.length, 1)
    assert.match(t.asked(), /- AC-1: it stays \(review: met; QA: met\)\n- AC-2: it is fast \(nobody answered\)/)
    assert.match(t.asked(), /-R nobody\/test --base main --head deadflow\//)
    const branch = `deadflow/${t.id()}`
    assert.equal(git(t.github, 'rev-parse', `${branch}^`), start)
    assert.equal(git(t.github, 'rev-parse', 'main'), start)
    assert.deepEqual(git(t.github, 'ls-tree', '--name-only', branch).split('\n'), ['a.txt', 'work.txt'])
    assert.equal(git(t.github, 'rev-parse', `${branch}:work.txt`), git(t.repo, 'rev-parse', `${commit}:work.txt`))
    assert.equal(git(t.github, 'show', '-s', '--format=%an', branch), 'Person')
    assert.equal(git(t.repo, 'rev-parse', 'HEAD'), local)
    assert.equal(git(t.repo, 'branch', '--format=%(refname:short)'), 'main', 'the branch is on GitHub')
  })

  it('a stopped delivery keeps the approval, goes on with the commit in the log, and is not looked at again once complete', async () => {
    const t = await interrupted(), right = readFileSync(t.pull, 'utf8'), closed = right.replace('OPEN', 'CLOSED'), prepared = t.notes('pull_request.prepared')
    assert.deepEqual(prepared, [t.tip()])
    t.timePasses()
    writeFileSync(t.pull, closed)
    await t.blocked(/pull\/1: it is closed, not open\. /)
    writeFileSync(t.pull, right)
    await t.delivered()
    assert.equal(t.tip(), prepared[0]); assert.equal(t.creates(), 1)
    t.cutAfter('pull_request.opened')
    writeFileSync(t.pull, closed)
    const asked = t.asked()
    await t.delivered()
    assert.equal(t.asked(), asked)
  })

  it('nothing is published until the log that holds the prepared commit is synced to disk', async () => {
    const t = delivery(), before = t.published(), disk = join(t.root, 'disk.mjs')
    // Syncing fails, and says which event was the last one in the file.
    writeFileSync(disk, `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
fs.fsyncSync = fd => { throw Error('not synced: ' + JSON.parse(fs.readFileSync(fd, 'utf8').trim().split('\\n').at(-1)).kind) }
syncBuiltinESMExports()
`)
    Object.assign(t.env, { NODE_OPTIONS: `--import=${disk}` })
    await t.cli('resume', t.id()!)
    assert.deepEqual(t.events().slice(-3).map(e => e.kind), ['pull_request.prepared', 'error', 'attempt.failed'])
    assert.match(t.events().at(-2).note, /not synced: pull_request\.prepared/)
    assert.deepEqual(t.published(), before); assert.equal(t.creates(), 0)
    const prepared = t.events().at(-3).note
    Object.assign(t.env, { NODE_OPTIONS: '' })
    await t.cli('resume', t.id()!)
    assert.equal(t.events().at(-1).kind, 'run.finished')
    assert.equal(t.tip(), prepared); assert.equal(t.creates(), 1)
  })

  it('a run with something published and no record of its commit stops, and does not save one', async () => {
    const t = await interrupted()
    t.cutAfter('integrated')
    await t.blocked(/already has the branch deadflow\/\w+ at \w{40} and the pull request https:\/\/example.invalid\/pull\/1, but this run has no record/)
    assert.deepEqual(t.notes('pull_request.prepared'), [])
  })

  for (const [when, how, creates] of [['saving its commit', undefined, 1], ['publishing the branch', 'unopened', 2], ['opening the pull request', 'broken', 1]] as const)
    it(`interrupted after ${when}, it delivers that same commit with another Git identity and a base that moved on`, () => {
      const t = direct(), prepared = how ? t.cut(how) : t.prepare()
      t.timePasses()
      assert.equal(t.open(prepared), url)
      assert.equal(t.tip(), prepared)
      assert.equal(git(t.github, 'show', '-s', '--format=%an %P', t.branch), `Person ${t.start}`)
      assert.equal(t.creates(), creates)
    })

  it('a pull request that is closed or is not the prepared one is refused until it is corrected', () => {
    const t = direct(), prepared = t.cut('broken'), right = readFileSync(t.pull, 'utf8'), open = () => t.open(prepared)
    // Each one is wrong in a single thing, so any that was let through would be taken as the delivery.
    const wrong = [{ state: 'CLOSED' }, { state: 'MERGED' }, { isCrossRepository: true }, { headRefName: 'deadflow/other' }, { baseRefName: 'other' }, { headRefOid: t.start }]
    writeFileSync(t.pull, `[${wrong.map((it, i) => JSON.stringify({ ...JSON.parse(right)[0], ...it, url: `https://example.invalid/pull/${i + 1}` })).join(',\n')}]\n`)
    t.stops(open, /pull\/1: it is closed, not open\. /, /pull\/2: it is merged, not open\. /, /pull\/3: its branch is in another repository, not in nobody\/test\. /,
      /pull\/4: it comes from deadflow\/other, not from deadflow\/approved\. /, /pull\/5: it goes into other, not into main\. /, RegExp(`pull/6: it is at ${t.start}, not at ${prepared}\\. `))
    writeFileSync(t.pull, right)
    fails('down')(t)
    t.stops(open, /gh pr list/)
    t.repair()
    assert.equal(open(), url)
    assert.equal(t.creates(), 1)
  })

  it('a branch that moved before there was a pull request is not overwritten', () => {
    const t = direct(), prepared = t.cut('unopened')
    git(t.github, 'update-ref', `refs/heads/${t.branch}`, t.start)
    t.stops(() => t.open(prepared), RegExp(`is at ${t.start}, and this run prepared ${prepared}`))
  })

  it('a prepared commit that was lost is not made again', () => {
    const t = direct(), prepared = t.prepare()
    rmSync(join(t.dir, 'delivery.git'), { recursive: true })
    t.stops(() => t.open(prepared), /is no longer in .*delivery\.git/)
  })

  it('with only the branch or only a closed pull request published, nothing is prepared', () => {
    const branch = direct(), pull = direct()
    branch.cut('unopened')
    branch.stops(branch.prepare, /already has the branch deadflow\/\w+ at \w{40}, but this run has no record/)
    pull.cut('broken')
    git(pull.github, 'update-ref', '-d', `refs/heads/${pull.branch}`)
    writeFileSync(pull.pull, readFileSync(pull.pull, 'utf8').replace('OPEN', 'CLOSED'))
    pull.stops(pull.prepare, /already has the pull request https:\/\/example.invalid\/pull\/1, but this run has no record/)
  })

  it('with nothing published a delivery is prepared, once GitHub can say so', () => {
    const t = direct()
    fails('down')(t)
    // A question that failed is not an absence.
    t.stops(t.prepare, /gh pr list/)
    t.repair()
    assert.equal(t.open(t.prepare()), url)
    assert.equal(t.creates(), 1)
  })

  it('work that sits on commits GitHub does not have is refused before spending anything', async () => {
    const t = setup()
    commitFile(t.repo, 'b.txt', 'not pushed\n')
    const { code, errors } = await t.cli('new', t.repo, 'fix')
    assert.notEqual(code, 0)
    assert.match(errors, /commits that are not in main of nobody\/test/)
    assert.equal(git(t.repo, 'branch', '--format=%(refname:short)'), 'main'); assert.equal(git(t.repo, 'worktree', 'list').split('\n').length, 1)
    assert.equal(t.id(), undefined)
  })

  it('without a branch there is nowhere to deliver', async () => {
    const t = setup()
    git(t.repo, 'checkout', '-q', '--detach')
    assert.match((await t.cli('new', t.repo, 'fix')).errors, /not on a branch/)
  })
})
