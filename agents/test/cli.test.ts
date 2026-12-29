import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { quiet, git, source as createSource } from './source.ts'

function setup(env: Record<string, string> = {}, declared?: null) {
  const root = mkdtempSync(join(tmpdir(), 'deadflow-cli-')), source = createSource(root, declared), ids: string[] = []
  // Through a link, as it is installed.
  const command = join(root, 'deadflow')
  symlinkSync(join(import.meta.dirname, '../cli.ts'), command)
  const all = { ...process.env, DEADFLOW_RUNS: root, DEADFLOW_PARTS: join(import.meta.dirname, 'fake.ts'), DEADFLOW_HOOK: quiet, FAKE: '', FAKE_DELAY: '5', ...env }
  const exec = (file: string, args: string[], cwd = root) => new Promise<{ code: number | null, out: string, err: string }>(done => {
    const p = spawn(file, args, { env: all, cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d)
    p.on('close', code => done({ code, out, err }))
  })
  const run = (...args: string[]) => exec(command, args)
  const ok = async (...args: string[]) => { const r = await run(...args); assert.equal(r.code, 0, r.err + r.out); return r.out }
  const events = (id: string) => readFileSync(join(root, id, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l))
  after(() => { for (const id of ids) writeFileSync(join(root, id, 'events.jsonl.cancel'), '') })
  return { root, source, run, ok, exec, command, events,
    has: (id: string, kind: string) => events(id).some(e => e.kind === kind),
    commit: (id: string): string => events(id).findLast(e => e.kind === 'commit').commit,
    async start(...args: string[]) { const id = (await ok('new', ...args)).split(' ')[0]; ids.push(id); return id },
    async refuses(why: RegExp, ...args: string[]) { const r = await run(...args); assert.equal(r.code, 1, r.out); assert.match(r.err, why) },
    /** Runs it in a terminal and types this at the question; `eof` closes the input instead. */
    typing: (reply: string, ...args: string[]) => exec('/usr/bin/expect', ['-c',
      `set timeout 20; spawn -noecho {${command}} ${args.join(' ')}; expect {\\[y/N\\]} {send ${reply === 'eof' ? '\\004' : `"${reply}\\r"`}}; expect eof; exit [lindex [wait] 3]`]),
    async kill(id: string) {
      const log = join(root, id, 'events.jsonl')
      process.kill(Number(execFileSync('pgrep', ['-f', `build/deadflow ${log}`], { encoding: 'utf8' })), 'SIGKILL')
      for (;;) { try { execFileSync('pgrep', ['-f', `build/deadflow ${log}`]) } catch { return } await sleep(20) }
    } }
}

/** The repositories made to compare that are still there. */
const left = (temporary: string) => readdirSync(temporary).filter(f => f.startsWith('deadflow-diff-'))

describe('cli', { concurrency: 5 }, () => {
  it('goes from the request to the merge, and only a yes in a terminal approves', async () => {
    const t = setup({ FAKE_NEARBY: 'odd' })
    const id = await t.start(t.source, 'fix the list')
    const seen = await t.ok('watch')
    assert.match(seen, /tests\.passed/); assert.match(seen, /waits for you/); assert.match(seen, /Know before deciding\n  NEARBY: review always/)
    assert.match(seen, /QA\n  passed \(1 checks described/); assert.match(await t.ok('status', id, '--full'), /SEEN: x/)
    assert.match(await t.ok(), new RegExp(`^${id}  waits for you  fix the list`))
    assert.match(await t.ok('diff'), /\+round; feedback/)
    await t.refuses(/needs a terminal/, 'approve', id)
    await t.refuses(/version waiting is/, 'approve', id, 'deadbeef')
    for (const no of ['n', '', 'eof']) {
      const r = await t.typing(no, 'approve')
      assert.equal(r.code, 1, r.out); assert.match(r.out, /leaves it in the branch deadflow/); assert.match(r.out, /Not approved/)
    }
    assert.ok(!t.has(id, 'decision.approved'))
    const yes = await t.typing('y', 'approve', id, t.commit(id))
    assert.equal(yes.code, 0, yes.out); assert.match(yes.out, /approved; it is in the branch deadflow/)
    assert.match(yes.out, new RegExp(` merge ${t.commit(id)}\\b`))
    assert.equal(git(t.source, 'rev-parse', `deadflow/${id}`), t.commit(id))
    assert.match(await t.ok('diff', id), /\+round; feedback/, 'the change can still be seen')
    await t.refuses(/none is in the state "waits for you"/, 'approve')
    await t.refuses(/already ended: done/, 'cancel', id)
  })

  it('sends back, approves and cancels with the engine stopped', async () => {
    const t = setup()
    const [a, b] = [await t.start(t.source, 'one'), await t.start(t.source, 'two')]
    await Promise.all([t.ok('watch', a), t.ok('watch', b)])
    await t.refuses(/several runs fit/, 'return', 'no')
    await Promise.all([t.kill(a), t.kill(b)])
    const first = t.commit(a)
    await t.ok('return', a, 'the list\njumps')
    await t.ok('watch', a)
    assert.notEqual(t.commit(a), first); assert.match(await t.ok('status', a), /person: the list\n  jumps/)
    await t.kill(a)
    const yes = await t.typing('yes', 'approve', a)
    assert.equal(yes.code, 0, yes.out)
    assert.match(await t.ok('cancel', b), /cancelled/)
    assert.match(await t.ok('status', b), /: cancelled/)
  })

  it('shows what each check answered about each criterion', async () => {
    const t = setup({ FAKE_CRITERIA: '["one","two"]', FAKE_REVIEW: 'NOT SEEN: AC-2: only by using it\nMET: AC-1: read', FAKE_QA: 'MET: AC-1: tried\nMET: AC-2: tried' })
    const id = await t.start(t.source, 'fix'), seen = await t.ok('watch', id)
    assert.match(seen, /Criteria\n  AC-1: one \(review: met; QA: met\)\n  AC-2: two \(review: not seen; QA: met\)\n/)
    assert.match(seen, /Review\n  passed: NOT SEEN: AC-2: only by using it \(1 checks/)
    assert.doesNotMatch(seen, /NOBODY SAW/)
  })

  it('says why a run stopped and goes on with it', async () => {
    const t = setup({ FAKE: 'develop:nothing' })
    const id = await t.start(t.source, 'fix')
    assert.match(await t.ok('watch', id), /Error\n  .*without changing[^]*deadflow resume/)
    await t.ok('resume')
    assert.match(await t.ok('watch', id), /waits for you/)
    await t.refuses(/already going/, 'resume', id)
  })

  it('takes the folder it is in, and warns about what is not committed', async () => {
    const t = setup()
    writeFileSync(join(t.source, 'a.txt'), 'edited\n')
    const r = await t.exec(t.command, ['new', 'fix'], t.source)
    assert.equal(r.code, 0, r.err); assert.match(r.out, /from main at .*uncommitted/)
    const c = r.out.split(' ')[0]
    await t.ok('cancel', c)
    assert.ok(!existsSync(join(t.root, c, 'repo')))
    assert.doesNotMatch(git(t.source, 'worktree', 'list') + git(t.source, 'branch'), new RegExp(c))
  })

  it('starts from a folder whose name ends in a space, and warns only if something is not committed', async () => {
    const t = setup(), inner = createSource(join(t.root, 'inner')), repo = t.source + ' '
    git(t.source, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', inner, 'sub'); git(t.source, 'commit', '-qm', 'submodule')
    renameSync(t.source, repo)
    const start = async () => { const out = await t.ok('new', repo, 'fix'); await t.ok('cancel', out.split(' ')[0]); return out }
    assert.doesNotMatch(await start(), /uncommitted/)
    writeFileSync(join(repo, 'sub/a.txt'), 'edited\n'); assert.match(await start(), /uncommitted/)
    git(join(repo, 'sub'), 'checkout', '-q', '--', 'a.txt'); assert.doesNotMatch(await start(), /uncommitted/)
    writeFileSync(join(repo, 'a.txt'), 'edited\n'); assert.match(await start(), /uncommitted/)
  })

  it('the change can be redirected: only its text, by nothing the repository configures, and nothing stays', async () => {
    const temporary = mkdtempSync(join(tmpdir(), 'deadflow-cli-tmp-')), t = setup({ TMPDIR: temporary })
    const id = await t.start(t.source, 'fix')
    await t.ok('watch', id)
    const ran = join(t.root, 'ran'), script = join(t.root, 'mark.sh')
    writeFileSync(script, `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 })
    git(t.source, 'config', 'color.ui', 'always'); git(t.source, 'config', 'diff.external', script)
    const blob = git(t.source, 'rev-parse', `${t.commit(id)}:work.txt`).slice(0, 7)
    assert.match(await t.ok('diff', id), new RegExp(`^diff --git a/work\\.txt b/work\\.txt\nnew file mode 100644\nindex 0{7}\\.\\.${blob}\n--- /dev/null\n\\+\\+\\+ b/work\\.txt\n@@ -0,0 \\+1 @@\n\\+round; feedback: [^\n\x1b]*\n$`))
    assert.ok(!existsSync(ran)); assert.deepEqual(left(temporary), [])
    assert.equal(await t.ok('diff', id, t.commit(id).slice(0, 8)), await t.ok('diff', id))
    for (const other of [git(t.source, 'rev-parse', 'HEAD'), t.commit(id).slice(0, 6), '']) await t.refuses(/has no version/, 'diff', id, other)
  })

  it('shows the change of a repository that names its objects with SHA-256', async () => {
    const t = setup()
    rmSync(join(t.source, '.git'), { recursive: true })
    git(t.source, 'init', '-q', '-b', 'main', '--object-format=sha256'); git(t.source, 'add', '-A'); git(t.source, 'commit', '-qm', 'base')
    const id = await t.start(t.source, 'fix')
    await t.ok('watch', id)
    assert.equal(t.commit(id).length, 64)
    assert.match(await t.ok('diff', id), /^diff --git a\/work\.txt b\/work\.txt\n[^]*\n\+round; feedback/)
  })

  it('in a terminal the change has color and a pager, and Ctrl-C removes nothing until the pager ends', async context => {
    const temporary = mkdtempSync(join(tmpdir(), 'deadflow-cli-tmp-'))
    const [pager, shown, held] = ['pager.sh', 'shown', 'held'].map(f => join(temporary, f))
    // Like less, it stays after Ctrl-C. It keeps what it was given, and says whether it wrote to a terminal and what was still there when it ended.
    writeFileSync(pager, `#!/bin/sh\ntrap '' INT\ntee '${shown}'\n[ -t 1 ] && echo terminal > '${held}'\necho PAGING\nread answer < /dev/tty\nls '${temporary}' >> '${held}'\n`, { mode: 0o755 })
    const t = setup({ TMPDIR: temporary, GIT_PAGER: pager, TERM: 'xterm' }), id = await t.start(t.source, 'fix')
    await t.ok('watch', id)
    // After an error in what -c gives it, expect would still end with 0.
    const r = await t.exec('/usr/bin/expect', ['-c', `if {[catch {set timeout 20; set paged 0; spawn -noecho {${t.command}} diff ${id};
      expect PAGING {set paged 1; send "\\003"; after 1000; send "\\r"}; if {!$paged} {error "the pager did not start"}; expect eof; wait} why]} {puts stderr $why; exit 9}; exit 0`])
    // A sandbox can allow no terminals. Then nothing was tried, which is not a pass; any other error is a failure.
    if (r.code === 9 && r.err.startsWith('The system has no more ptys')) return context.skip('NOT TESTED: no terminal can be opened here, so color, pager and Ctrl-C were not tried')
    const said = `expect said: ${r.err}${r.out}`
    assert.equal(r.code, 0, said); assert.ok(existsSync(held), said)
    assert.match(readFileSync(shown, 'utf8'), /\x1b\[32m\+/)
    assert.match(readFileSync(held, 'utf8'), /^terminal\n[^]*deadflow-diff-/); assert.deepEqual(left(temporary), [])
  })

  it('does not take a mistake for an order', async () => {
    const t = setup({}, null)
    assert.match(await t.ok(), /No runs yet/); assert.match(await t.ok('--help'), /usage/)
    for (const args of [['bogus'], ['new'], ['new', t.source], ['new', t.source, ' '], ['new', t.source, 'fix', 'this'], ['cancel'], ['return'], ['status', 'a', 'b']])
      assert.equal((await t.run(...args)).code, 2, args.join(' '))
    await t.refuses(/no folder/, 'new', 'nowhere', 'fix')
    await t.refuses(/does not say how it is worked on/, 'new', t.source, 'fix')
    await t.refuses(/no run \.\.\/source/, 'status', '../source')
    assert.match(await t.ok(), /No runs yet/)
  })

  it('a lone run id is not a reason, and notes cannot drive the terminal', async () => {
    const t = setup()
    const id = await t.start(t.source, 'red \x1b[2Jtext')
    await t.ok('watch', id)
    assert.equal((await t.run('return', id)).code, 2)
    assert.ok(!t.has(id, 'decision.returned'))
    const out = await t.ok('status', id.slice(0, 6))
    assert.match(out, /red \[2Jtext/); assert.ok(!out.includes('\x1b'))
  })

  it('init writes only .deadflow, corrects it until it works, and leaves the commit to the person', async () => {
    const t = setup({ FAKE_SETUP: 'merges', FAKE: 'try:failed' }, null)
    git(t.source, 'remote', 'add', 'origin', 'git@github.com:someone/thing.git')
    const head = git(t.source, 'rev-parse', 'HEAD'), out = await t.ok('init', t.source)
    assert.match(out, /it works\./); assert.match(out, /3 tests passed/); assert.match(out, /a signature/); assert.match(out, /\.deadflow\/flow\.json/)
    // First a delivery that is not Claude's to choose, then the failure of the tests.
    assert.match(readFileSync(join(t.root, 'setup.txt'), 'utf8'), /^<>\n<"delivery" has to be exactly .*>\n<error: no such module>\n$/)
    assert.deepEqual(JSON.parse(readFileSync(join(t.source, '.deadflow/flow.json'), 'utf8')).delivery, { kind: 'pull-request', repository: 'someone/thing' })
    assert.ok(statSync(join(t.source, '.deadflow/check')).mode & 0o100)
    assert.equal(git(t.source, 'status', '--porcelain'), '?? .deadflow/'); assert.equal(git(t.source, 'rev-parse', 'HEAD'), head)
    assert.equal(git(t.source, 'worktree', 'list').split('\n').length, 1); assert.match(git(t.source, 'remote'), /origin/)
    // The second time it only tries what is there, with no model.
    writeFileSync(join(t.source, '.deadflow/qa.md'), 'Mine.\n')
    assert.match((await t.exec('/usr/bin/env', ['FAKE=', t.command, 'init', t.source])).out, /tried and not changed: it works/)
    assert.equal(readFileSync(join(t.source, '.deadflow/qa.md'), 'utf8'), 'Mine.\n')
    assert.equal(readFileSync(join(t.root, 'setup.txt'), 'utf8').split('\n').length, 4)
  })

  it('init says so when it cannot make it work', async () => {
    const unfit = setup({ FAKE_SETUP: 'unfit' }, null)
    await unfit.refuses(/cannot work on this project as it is: it is a poem/, 'init', unfit.source)
    assert.ok(!existsSync(join(unfit.source, '.deadflow')))
    for (const [env, why, tries] of [[{ FAKE: 'try:stuck' }, /Docker is not running/, 1], [{ FAKE_SETUP: 'broken' }, /its own tests fail/, 1],
      [{ FAKE: Array(5).fill('try:failed').join() }, /no such module/, 5]] as const) {
      const t = setup(env as Record<string, string>, null), r = await t.run('init', t.source)
      assert.equal(r.code, 1, r.out); assert.match(r.out, /DOES NOT WORK YET/); assert.match(r.out, why)
      assert.equal(readFileSync(join(t.root, 'setup.txt'), 'utf8').match(/^</gm)!.length, tries)
      assert.ok(existsSync(join(t.source, '.deadflow/flow.json')))
    }
    // What nobody may run is not handed over either: the next init would take it as looked at.
    for (const env of [{ FAKE: Array(5).fill('refuses:failed').join() }, { FAKE_SETUP: 'merges,merges,merges,merges,merges' }, { FAKE_SETUP: 'broken', FAKE: 'refuses:failed' }]) {
      const t = setup(env as Record<string, string>, null)
      git(t.source, 'remote', 'add', 'origin', 'git@github.com:someone/thing.git')
      await t.refuses(/nothing was changed/, 'init', t.source)
      assert.ok(!existsSync(join(t.source, '.deadflow')))
    }
    await unfit.refuses(/not a Git repository/, 'init', unfit.root)
  })
})
