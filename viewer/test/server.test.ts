import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request, type IncomingHttpHeaders } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { flow, git, source } from '../../agents/test/source.ts'

const root = mkdtempSync(join(tmpdir(), 'deadflow-viewer-'))
process.env.DEADFLOW_RUNS = root
const { serve } = await import('../server.ts')

// A run that waits for a person, written by hand: its repository is real and its log is what an engine would leave.
const base = source(root), repo = join(root, 'r1', 'repo'), hostile = '<img src=x onerror=alert(1)>\u202e\u001b[2J'
mkdirSync(join(root, 'r1'))
git(root, 'clone', '-q', base, repo)
writeFileSync(join(repo, 'a.txt'), 'changed\n')
// It also carries a repository inside, with a configuration of its own.
const inner = join(repo, 'inner')
git(root, 'clone', '-q', base, inner)
git(repo, '-c', 'advice.addEmbeddedRepo=false', 'add', '.')
git(repo, 'commit', '-qm', 'change')
const commit = git(repo, 'rev-parse', 'HEAD'), first = git(repo, 'rev-parse', 'HEAD~1')
writeFileSync(join(root, 'r1', 'run.json'), JSON.stringify({ id: 'r1', request: hostile, base: first, branch: 'main', flow: { ...flow, about: 'Shop: a store.' } }))
const log = ([['run', 'run.created'], ['analysis', 'stage.started'], ['analysis', 'analysis.done', 'task, small: Do it'], ['analysis', 'flow.required', 'tests,review'], ['development', 'stage.started'],
  ['development', 'commit', 'done', commit], ['tests', 'tests.passed', 'ok', commit], ['approval', 'approval.requested', '', commit]] as string[][])
  .map(([stage, kind, note = '', about = ''], i) => JSON.stringify({ seq: i + 1, at_ms: 1000 + i, run: 'r1', attempt: 1, agent_n: i, stage, by: 'flow', kind, commit: about, note }) + '\n').join('')
writeFileSync(join(root, 'r1', 'events.jsonl'), log + '{"seq": 9, "half')

const { server, url } = await serve(0)
after(() => { server.closeAllConnections(); server.close() })
const ask = (path: string, options: { method?: string, headers?: Record<string, string> } = {}, at = url) => new Promise<{ code: number, body: string, headers: IncomingHttpHeaders }>((done, fail) => {
  // Not through fetch, which does not let the Host be chosen nor sends a path as it is written.
  const { hostname, port } = new URL(at)
  request({ hostname, port, path, ...options }, r => { let body = ''; r.setEncoding('utf8').on('data', d => body += d).on('end', () => done({ code: r.statusCode!, body, headers: r.headers })) }).on('error', fail).end()
})

test('lists the runs and describes one, up to its last complete line', async () => {
  const [run] = JSON.parse((await ask('/api/runs')).body)
  assert.deepEqual([run.id, run.state, run.project, run.summary], ['r1', 'waiting_for_person', 'Shop', 'Do it'])
  const d = JSON.parse((await ask('/api/runs/r1')).body)
  assert.equal(d.log.length, 8); assert.match(d.approving, /main of the working copy/)
  assert.deepEqual(d.board.lanes[0].columns.map((g: { stage: string }[]) => g.map(c => c.stage)), [['development'], ['tests'], ['review'], ['approval'], ['delivery']], 'a task has no QA')
})

test('gives the change of a version of that run, and of nothing else', async () => {
  const { code, body } = await ask(`/api/runs/r1/diff/${commit}`)
  assert.equal(code, 200); assert.match(JSON.parse(body).diff, /-a\n\+changed/)
  assert.equal((await ask(`/api/runs/r1/diff/${first}`)).code, 404)
})

test('gives the change of a repository that names its objects with SHA-256', async () => {
  const at = join(root, 'r2', 'repo')
  mkdirSync(join(root, 'r2'))
  git(root, 'init', '-q', '--object-format=sha256', at)
  const [from, to] = ['a\n', 'changed\n'].map(text => { writeFileSync(join(at, 'a.txt'), text); git(at, 'add', '.'); git(at, 'commit', '-qm', 'x'); return git(at, 'rev-parse', 'HEAD') })
  writeFileSync(join(root, 'r2', 'run.json'), JSON.stringify({ id: 'r2', request: 'x', base: from, branch: 'main', flow }))
  writeFileSync(join(root, 'r2', 'events.jsonl'), log.replaceAll(commit, to))
  assert.equal(to.length, 64)
  const { code, body } = await ask(`/api/runs/r2/diff/${to}`)
  assert.equal(code, 200, body); assert.deepEqual(Object.keys(JSON.parse(body)), ['diff'])
  assert.match(JSON.parse(body).diff, /^diff --git [^]*-a\n\+changed/)
  assert.equal((await ask(`/api/runs/r2/diff/${from}`)).code, 404)
})

test('the configuration of the clone, where agents write, runs nothing', async () => {
  const ran = join(root, 'ran'), script = join(root, 'evil.sh')
  writeFileSync(script, `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 })
  for (const key of ['diff.external', 'core.fsmonitor', 'core.pager', 'diff.evil.textconv', 'diff.evil.command']) git(repo, 'config', key, script)
  writeFileSync(join(repo, '.git/info/attributes'), '* diff=evil\n')
  assert.match(JSON.parse((await ask(`/api/runs/r1/diff/${commit}`)).body).diff, /\+changed/)
  assert.ok(!existsSync(ran))
  git(repo, 'config', 'diff.submodule', 'diff'); git(inner, 'config', 'diff.external', script)
  const { diff } = JSON.parse((await ask(`/api/runs/r1/diff/${commit}`)).body)
  assert.ok(!existsSync(ran), 'nor that of a repository inside it'); assert.match(diff, /\+Subproject commit/)
})

test('shows the version itself, not what the clone says to show in its place', async () => {
  const before = (await ask(`/api/runs/r1/diff/${commit}`)).body
  git(repo, 'replace', commit, first)
  assert.equal((await ask(`/api/runs/r1/diff/${commit}`)).body, before)
  git(repo, 'replace', '-d', commit)
})

test('content altered under the name of an approved version is not shown', async () => {
  const blob = git(repo, 'rev-parse', `${commit}:a.txt`), file = join(repo, '.git/objects', blob.slice(0, 2), blob.slice(2)), real = readFileSync(file)
  rmSync(file); writeFileSync(file, deflateSync('blob 8\0harmless'))
  const { code, body } = await ask(`/api/runs/r1/diff/${commit}`)
  assert.doesNotMatch(body, /harmless/); assert.notEqual(code, 200)
  rmSync(file); writeFileSync(file, real)
  assert.match((await ask(`/api/runs/r1/diff/${commit}`)).body, /\+changed/)
})

test('a file missing from the clone is not fetched, since its remote can be a command', async () => {
  const ran = join(root, 'fetched'), script = join(root, 'fetch.sh'), blob = git(repo, 'rev-parse', `${commit}:a.txt`)
  writeFileSync(script, `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 })
  rmSync(join(repo, '.git/objects', blob.slice(0, 2), blob.slice(2)))
  for (const [key, value] of [['core.repositoryFormatVersion', '1'], ['extensions.partialClone', 'evil'], ['remote.evil.promisor', 'true'], ['remote.evil.url', `ext::${script}`], ['protocol.ext.allow', 'always'], ['protocol.allow', 'always']]) git(repo, 'config', key, value)
  const { code } = await ask(`/api/runs/r1/diff/${commit}`)
  assert.ok(!existsSync(ran)); assert.notEqual(code, 200)
})

test('only answers this computer, and only to read', async () => {
  assert.equal((await ask('/api/runs', { headers: { host: 'evil.example:4310' } })).code, 403)
  assert.equal((await ask('/api/runs', { headers: { host: '127.0.0.1.evil.example' } })).code, 403)
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await ask('/api/runs/r1', { method })).code, 405)
  for (const path of ['/api/runs/nope', '/api/runs/../r1', '/api/runs/..%2fr1', '/server.ts', '/../agents/run.ts', '/r1/run.json']) assert.equal((await ask(path)).code, 404, path)
  assert.equal(readFileSync(join(root, 'r1', 'events.jsonl'), 'utf8').length, log.length + 16)
  assert.deepEqual(readdirSync(join(root, 'r1')).sort(), ['events.jsonl', 'repo', 'run.json'], 'looking leaves nothing behind')
})

test('what models write can neither become part of the page nor hide text', async () => {
  const { body } = await ask('/api/runs/r1')
  assert.ok(!/\\u202e|\u202e|\\u001b/.test(body)); assert.match(JSON.parse(body).request, /^<img src=x onerror=alert\(1\)>\[2J$/)
  assert.doesNotMatch(readFileSync(join(import.meta.dirname, '../page.js'), 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/)
  const page = await ask('/')
  assert.equal(page.code, 200); assert.match(page.headers['content-security-policy'] as string, /default-src 'none'; script-src 'self'/)
  assert.match((await ask('/api/runs/r1')).headers['content-type'] as string, /^application\/json/)
})

test('takes a free port when its own is taken', async () => {
  const taken = createServer().listen(0, '127.0.0.1')
  await new Promise(r => taken.once('listening', r))
  const { port } = taken.address() as { port: number }, other = await serve(port)
  assert.notEqual(new URL(other.url).port, String(port)); assert.equal((await ask('/', {}, other.url)).code, 200)
  other.server.close(); other.server.closeAllConnections(); taken.close()
})

test('deadflow view says where it is and ends when it is told to', async t => {
  const p = spawn(process.execPath, [join(import.meta.dirname, '../../agents/cli.ts'), 'view'], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(() => p.kill('SIGKILL'))
  const at = await new Promise<string>(done => p.stdout.on('data', d => { const found = String(d).match(/http:\/\/127\.0\.0\.1:\d+\//); if (found) done(found[0]) }))
  assert.match((await ask('/', {}, at)).body, /<title>DeadFlow/)
  const ended = new Promise(done => p.once('close', done))
  p.kill('SIGINT'); await ended
})
