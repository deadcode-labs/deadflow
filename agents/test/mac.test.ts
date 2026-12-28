import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { cleanEnv, requireChatGPT, requireClaude, requireIncluded } from '../accounts.ts'
import { executor, type Exec } from '../exec.ts'
import { bundleId, packageApp, packageFolder, packageForSimulator } from '../package.ts'
import { checkScript, checkSuite, isolation } from '../swift.ts'

const exec = executor(new AbortController().signal)
function folder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'deadflow-mac-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
/** A project whose script leaves a tiny app, and the version of it that gets packaged. */
function project(t: TestContext, extra = '') {
  const root = folder(t), id = 'r1234567', target = join(root, 'apps/one')
  const script = `#!/bin/sh
set -e
[ "$1" = empaquetar ]
app="$2/Cup.app/Contents"
mkdir -p "$app/MacOS"
cat > "$app/Info.plist" <<'END'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Cup</string>
<key>CFBundleIdentifier</key><string>dev.example.cup</string></dict></plist>
END
printf '#!/bin/sh\\ntrue\\n' > "$app/MacOS/Cup"
chmod +x "$app/MacOS/Cup"
${extra}
`
  const pack = (version = 'a'.repeat(40), to = target, short = false) => {
    const work = mkdtempSync(join(root, 'work-')), checkout = join(work, 'checkout')
    mkdirSync(checkout)
    writeFileSync(join(checkout, 'pack'), script, { mode: 0o755 })
    return packageApp(exec, checkout, 'pack', to, id, version, false, short)
  }
  return { root, id, target, pack }
}
const value = (app: string, key: string) => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim()

test('project code cannot read or write outside its copy, nor use the network', async t => {
  const root = folder(t), checkout = join(root, 'work/checkout'), own = join(root, 'own.txt')
  mkdirSync(checkout, { recursive: true })
  writeFileSync(own, 'mine')
  writeFileSync(join(checkout, 'try.mjs'), `import fs from 'node:fs'
import net from 'node:net'
const refused = f => { try { f(); return false } catch (e) { return ['EPERM', 'EACCES'].includes(e.code) } }
const read = refused(() => fs.readFileSync(${JSON.stringify(own)})), write = refused(() => fs.writeFileSync(${JSON.stringify(own)}, 'x'))
fs.writeFileSync('inside.txt', 'ok')
const s = net.createServer()
s.on('error', e => console.log(JSON.stringify({ read, write, listen: ['EPERM', 'EACCES'].includes(e.code) })))
s.listen(0, '127.0.0.1', () => { console.log('the network is on'); s.close() })`)
  const isolated = await isolation(exec, checkout)
  const result = await isolated.run(checkout, [process.execPath, 'try.mjs']).finally(isolated.clean)
  assert.equal(result.output.trim(), '{"read":true,"write":true,"listen":true}', result.error)
  assert.equal(readFileSync(own, 'utf8'), 'mine')
})

test('a project that asks for the network gets it, and still not the files or the sockets of others', async t => {
  const root = folder(t), checkout = join(root, 'work/checkout'), own = join(root, 'own.txt'), taken = join(mkdtempSync('/tmp/deadflow-test-'), 's')
  t.after(() => rmSync(dirname(taken), { recursive: true, force: true }))
  mkdirSync(checkout, { recursive: true })
  writeFileSync(own, 'mine')
  const others = net.createServer(s => s.end()).listen(taken)
  t.after(() => others.close())
  writeFileSync(join(checkout, 'try.mjs'), `import fs from 'node:fs'
import net from 'node:net'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
const code = f => { try { f(); return 'ok' } catch (e) { return e.code } }
const opens = where => new Promise(done => { const s = net.connect(where, () => { s.destroy(); done('ok') }); s.on('error', e => done(e.code)) })
const serves = where => new Promise(done => { const s = net.createServer(c => c.end()); s.on('error', e => done(e.code))
  s.listen(where, async () => { const r = await opens(typeof where === 'string' ? where : s.address()); s.close(); done(r) }) })
console.log([code(() => fs.readFileSync(${JSON.stringify(own)})), await serves({ port: 0, host: '127.0.0.1' }), await serves(join(homedir(), 's')), await opens(${JSON.stringify(taken)})].join())`)
  const isolated = await isolation(exec, checkout, true)
  const result = await isolated.run(checkout, [process.execPath, 'try.mjs']).finally(isolated.clean)
  assert.equal(result.output.trim(), 'EPERM,ok,ok,EPERM', result.error)
})

test("in the system's temporary folder, only what Swift's tools create for themselves can be written", async t => {
  const checkout = join(folder(t), 'checkout')
  mkdirSync(checkout)
  const isolated = await isolation(exec, checkout)
  t.after(isolated.clean)
  const inside = async (name: string) => (await isolated.run(checkout, ['/bin/sh','-c',
    `d=$(/usr/bin/getconf DARWIN_USER_TEMP_DIR); d=\${d%/}; case $d in */deadflow-*) d=\${d%/deadflow-*};; esac; mkdir "$d/$1" && rmdir "$d/$1"`, 'sh', name])).ok
  assert.equal(await inside('TemporaryDirectory.' + process.pid), true)
  assert.equal(await inside('deadflow-other-' + process.pid), false)
})

test('a cancelled program ends with everything it started', async () => {
  const stop = new AbortController()
  const running = executor(stop.signal)('/', '/bin/sh', ['-c', 'sleep 30 & wait'])
  setTimeout(() => stop.abort(), 200)
  await assert.rejects(running, /stopped/)
})

test('a long report starts with the tests that failed', async t => {
  const checkout = join(folder(t), 'checkout')
  mkdirSync(checkout)
  const failed = '✘ Test uno() recorded an issue at Sample.swift:4:3: Expectation failed'
  const passed = Array.from({ length: 400 }, (_, i) => `✔ Test number${i}() passed after 0.1 seconds.`).join('\n')
  const output = [failed, passed, 'x'.repeat(6000), '✘ Test run with 401 tests failed after 9 seconds with 1 issue.'].join('\n')
  const fake: Exec = async (cwd, command, args) => command.endsWith('getconf') ? exec(cwd, command, args) : { ok: false, output, error: '' }
  const suite = await checkSuite(fake, checkout)
  assert.ok(suite.output.startsWith(failed))
  assert.ok(suite.output.length < 5300 && !suite.output.includes('number7()'))
  assert.match(suite.output, /401 tests failed/)
})

test('only a named failure is blamed on the code', async t => {
  const cause = async (output: string, ok = false) => {
    const checkout = join(folder(t), 'checkout')
    mkdirSync(checkout)
    const fake: Exec = async (cwd, command, args) => command.endsWith('getconf') ? exec(cwd, command, args) : { ok, output, error: '' }
    return (await checkSuite(fake, checkout)).cause
  }
  const issue = (title: string, detail: string) => `✘ Test ${title} recorded an issue at Sample.swift:4:3: ${detail}\n✘ Test ${title} failed after 0.1 seconds with 1 issue.`
  const cases: [string, string][] = [
    ['interrupted', "Build complete! (12.40s)\nerror: Process 'swiftpm-testing-helper Sample' exited with unexpected signal code 5"],
    ['interrupted', ''], ['interrupted', 'sandbox-exec: sandbox_apply: Operation not supported'],
    ['interrupted', '✘ Test uno() failed after 0.1 seconds.\nerror: exited with unexpected signal code 11'],
    ['denied', 'error: XCTest not available: terminated(1)'], ['denied', 'fatal: unable to access: Could not resolve host: example.invalid'],
    ['denied', 'Sample.swift: Operation not permitted'], ['denied', issue('"server started"', 'Caught error: Operation not permitted')],
    ['code', "/w/Sample.swift:3:9: error: cannot find 'x' in scope"], ['code', issue('uno()', 'Expectation failed')],
    ['code', issue('"handles EACCES"', 'Expectation failed')], ['code', 'Executed 4 tests, with 1 failure (0 unexpected) in 0.1 (0.1) seconds'],
    ['code', 'Sample.swift:4: error: -[SampleTests.Older testUno] : XCTAssertEqual failed'],
    ['missing', 'error: Could not find Package.swift in this directory']]
  for (const [expected, output] of cases) assert.equal(await cause(output), expected, output)
  // What macOS says about its own fonts is not the reason, however much of it there is.
  const fonts = 'sandbox_extension_issue_file failed for /System/Library/Fonts: 1 (Operation not permitted)\n'.repeat(200)
  assert.equal(await cause(fonts + issue('uno()', 'Expectation failed')), 'code')
  assert.equal(await cause('Build complete!', true), 'missing')
  assert.equal(await cause('Test run with 3 tests passed after 0.1 seconds.', true), undefined)
})

describe('packaging', { concurrency: true }, () => {
  test('each version is an app with its own name, identity and data', async t => {
    const { id, root, target, pack } = project(t), version = 'a'.repeat(40)
    const { app } = await pack(version)
    assert.equal(basename(app!), 'Cup aaaaaaaa.app')
    assert.equal(value(app!, 'CFBundleIdentifier'), bundleId(id, version))
    assert.equal(value(app!, 'LSEnvironment.CFFIXED_USER_HOME'), join(target, 'datos'))
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', app!], { stdio: 'ignore' })
    const other = await pack('b'.repeat(40), join(root, 'apps/two'))
    assert.notEqual(value(other.app!, 'CFBundleIdentifier'), value(app!, 'CFBundleIdentifier'))
  })
  test('an app that needs it knows its data by a path short enough for a socket', async t => {
    const { target, pack } = project(t), { app, home } = await pack(undefined, target, true)
    t.after(() => unlinkSync(home!))
    assert.equal(value(app!, 'LSEnvironment.HOME'), home)
    assert.equal(realpathSync(home!), realpathSync(join(target, 'datos')))
    assert.ok(join(home!, 'Library/Application Support/Program/agents-0123456789ab.sock').length <= 103)
    unlinkSync(home!)
    assert.equal((await pack(undefined, target, true)).home, home)
    assert.ok(existsSync(home!))
  })
  test('an app that is missing, damaged or signed again is prepared again and keeps its data', async t => {
    const { target, pack } = project(t)
    const { app } = await pack(), program = join(app!, 'Contents/MacOS/Cup'), note = join(target, 'datos/note.txt')
    writeFileSync(note, 'mine')
    const damages = [() => rmSync(app!, { recursive: true }), () => writeFileSync(program, '#!/bin/sh\nfalse\n'), () => chmodSync(program, 0o644),
      () => { writeFileSync(program, '#!/bin/sh\nfalse\n'); execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app!], { stdio: 'ignore' }) },
      () => renameSync(app!, join(target, 'Other.app')), () => rmSync(join(target, 'sello.json'))]
    for (const damage of damages) {
      damage()
      assert.equal((await pack()).app, app)
      assert.match(readFileSync(program, 'utf8'), /true/)
      execFileSync(program)
      assert.equal(readFileSync(note, 'utf8'), 'mine')
    }
    assert.deepEqual(readdirSync(dirname(target)), [basename(target)])
  })
  test('an app that cannot run or points outside itself is refused', async t => {
    for (const [extra, problem] of [['chmod -x "$app/MacOS/Cup"', /permission to run/], ['ln -s /etc/hosts "$app/link"', /cannot be opened/],
      ['echo x > "$app/file"; ln -s "$app/file" "$app/link"', /cannot be opened/],
      [`mv "$2" "$2-real"; ln -s "$2-real" "$2"`, /cannot be opened/]] as const) {
      const { target, pack } = project(t, extra)
      await assert.rejects(pack(), problem)
      assert.equal(existsSync(target), false)
    }
  })
  test('a script that fails says why and leaves nothing to open', async t => {
    const { target, pack } = project(t, 'echo "no icon" >&2; exit 3')
    const result = await pack()
    assert.match(result.rejected!, /could not package/)
    assert.match(result.output!, /no icon/)
    assert.equal(existsSync(target), false)
    assert.match((await project(t, 'cp -R "$2/Cup.app" "$2/Two.app"').pack()).rejected!, /exactly one app/)
  })
})

describe('results of other kinds', { concurrency: true }, () => {
  const sources = (t: TestContext, script: string) => {
    const root = folder(t), target = join(root, 'apps/one')
    const checkout = () => {
      const tree = join(mkdtempSync(join(root, 'work-')), 'checkout')
      mkdirSync(tree)
      writeFileSync(join(tree, 'pack'), '#!/bin/sh\nset -e\n' + script, { mode: 0o755 })
      return tree
    }
    return { target, checkout }
  }
  test('a folder is kept as the script left it, and made again only if it changes', async t => {
    const { target, checkout } = sources(t, 'date +%s%N > "$2/when"; echo made > "$2/game"')
    const make = async () => (await packageFolder(exec, checkout(), 'pack', target)).folder!
    const folder = await make(), when = () => readFileSync(join(folder, 'when'), 'utf8'), first = when()
    await make()
    assert.equal(when(), first)
    writeFileSync(join(folder, 'game'), 'changed')
    await make()
    assert.equal(readFileSync(join(folder, 'game'), 'utf8'), 'made\n')
    const refused = async (script: string) => { const s = sources(t, script); return packageFolder(exec, s.checkout(), 'pack', s.target) }
    assert.match((await refused('true')).rejected!, /left nothing/)
    await assert.rejects(refused('ln -s /etc/hosts "$2/link"'), /cannot be opened/)
  })
  test('only one app built for the simulator is accepted', async t => {
    const app = (platform: string) => `mkdir "$2/Cup.app"; cat > "$2/Cup.app/Info.plist" <<'END'
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>dev.example.cup</string>
<key>CFBundleSupportedPlatforms</key><array><string>${platform}</string></array></dict></plist>
END
`
    const make = (script: string) => { const s = sources(t, script); return packageForSimulator(exec, s.checkout(), 'pack', s.target) }
    const good = await make(app('iPhoneSimulator'))
    assert.deepEqual([basename(good.app!), good.bundle], ['Cup.app', 'dev.example.cup'])
    assert.match((await make(app('iPhoneOS'))).rejected!, /for the iOS simulator/)
    assert.match((await make(app('iPhoneSimulator') + 'cp -R "$2/Cup.app" "$2/Two.app"')).rejected!, /exactly one app/)
  })
  test('a script of tests is judged by its exit code, and its isolation is not a failure of the code', async t => {
    const run = (script: string) => checkScript(exec, sources(t, script).checkout(), 'pack')
    assert.equal((await run('echo fine')).passed, true)
    assert.equal((await run('echo "1 is not 2"; exit 1')).cause, 'code')
    assert.equal((await run('echo mine > /Users/Shared/deadflow-test')).cause, 'denied')
  })
})

test('Codex runs only on the included quota of a personal session', () => {
  const account = { type: 'chatgpt', planType: 'plus' }
  const quota = { limitId: 'codex', planType: 'plus', primary: { usedPercent: 10 }, secondary: null, rateLimitReachedType: null, spendControlReached: false,
    credits: { unlimited: false, hasCredits: false, balance: '0' } }
  const check = (change = {}, ordinaryUsageAllowed: boolean | null = true) =>
    requireIncluded(account, { ordinaryUsageAllowed, rateLimits: { ...quota, ...change }, rateLimitsByLimitId: null })
  requireChatGPT(account); check()
  for (const other of [null, { type: 'apiKey' }, { type: 'chatgpt', planType: 'business' }]) assert.throws(() => requireChatGPT(other))
  assert.throws(() => check({}, null))
  for (const change of [{ primary: { usedPercent: 100 } }, { primary: null }, { rateLimitReachedType: 'primary' }, { credits: null },
    { credits: { ...quota.credits, hasCredits: true } }, { credits: { ...quota.credits, balance: '5' } }]) assert.throws(() => check(change), JSON.stringify(change))
})

test('Claude runs only on the included quota of a personal session', () => {
  type Args = Parameters<typeof requireClaude>
  const account = { apiProvider: 'firstParty', subscriptionType: 'Claude Max' }
  const limits = { extra_usage: { is_enabled: false }, five_hour: { utilization: 10 }, seven_day: { utilization: 20 } }
  const check = (who = {}, usage = {}) => requireClaude({ ...account, ...who } as Args[0],
    { subscription_type: 'max', rate_limits_available: true, rate_limits: limits, ...usage } as Args[1])
  check()
  for (const who of [{ apiProvider: 'bedrock' }, { apiKeySource: 'user' }, { subscriptionType: 'Claude Pro' }]) assert.throws(() => check(who), JSON.stringify(who))
  for (const usage of [{ subscription_type: 'team' }, { rate_limits_available: false }, { rate_limits: { ...limits, extra_usage: { is_enabled: true } } },
    { rate_limits: { ...limits, extra_usage: undefined } }, { rate_limits: { ...limits, five_hour: { utilization: 100 } } }]) assert.throws(() => check({}, usage), JSON.stringify(usage))
})

test('a model gets no variable of this process', () => {
  assert.deepEqual(Object.keys(cleanEnv()).sort(), ['HOME', 'LANG', 'PATH', 'USER'])
})
