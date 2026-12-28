// GitHub is a local bare repository here, and gh a script that remembers what it was asked. Nothing leaves this computer.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { quiet, flow, git, source } from './source.ts'

const commitFile = (repo: string, file: string, text: string) => { writeFileSync(join(repo, file), text); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', file) }
/** A project whose code is on GitHub and whose .deadflow is only here. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'deadflow-deliver-')), repo = source(root, null), github = join(root, 'github.git'), bin = join(root, 'bin'), runs = join(root, 'runs')
  git(root, 'clone', '-q', '--bare', repo, github)
  mkdirSync(join(repo, '.deadflow')); writeFileSync(join(repo, '.deadflow/qa.md'), 'Try it.\n')
  commitFile(repo, '.deadflow/flow.json', JSON.stringify({ ...flow, delivery: { kind: 'pull-request', repository: 'nobody/test' } }))
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
cd '${root}'
echo "$@" >> asked
case "$2" in
  list) if [ -f opened ]; then echo '[{"url":"https://example.invalid/pull/1"}]'; else echo '[]'; fi ;;
  create) touch opened; [ -f broken ] && exit 1; echo https://example.invalid/pull/1 ;;
esac
`)
  chmodSync(join(bin, 'gh'), 0o755)
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, DEADFLOW_RUNS: runs, DEADFLOW_PARTS: join(import.meta.dirname, 'fake.ts'), DEADFLOW_HOOK: quiet, FAKE: '',
    FAKE_CRITERIA: '["it stays","it is fast"]', FAKE_REVIEW: 'MET: AC-1: read', FAKE_QA: 'MET: AC-1: tried',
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
    for (const end = Date.now() + 15000; Date.now() < end; await sleep(10)) { const e = events().find(e => e.kind === kind); if (e) return e }
    assert.fail(`never saw ${kind}: ${events().map(e => e.kind)}`)
  }
  return { root, repo, github, cli, id, events, until, asked: () => existsSync(join(root, 'asked')) ? readFileSync(join(root, 'asked'), 'utf8') : '' }
}

describe('delivery', { concurrency: 3 }, () => {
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
