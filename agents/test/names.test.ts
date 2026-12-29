// The names of networks and volumes that `deadflow init` accepts, with a simulated Docker: nothing here can touch a real one.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'deadflow-names-test-'))), log = join(root, 'log'), wanted = join(root, 'wanted'), source = join(root, 'source')
for (const folder of [wanted, source]) mkdirSync(folder)
// Notes down each call, with the address of the website at the end. It reads the files as Compose does: it joins them,
// leaves out what no service uses, unless told to show all, and gives a name to what has none, unless told not to normalize.
const docker = join(root, 'docker.cjs')
writeFileSync(docker, `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs')
const args = process.argv.slice(2), url = process.env.DEADFLOW_URL ?? ''
appendFileSync(${JSON.stringify(log)}, JSON.stringify([...args, url]) + '\\n')
if (args.includes('run')) console.log('Tests: 1')
if (args.includes('config')) {
  const raw = args.includes('--no-normalize'), project = args[args.indexOf('-p') + 1], file = { services: {}, networks: {}, volumes: {} }
  for (const [i, flag] of args.entries()) if (flag === '-f') {
    const more = JSON.parse(readFileSync(args[i + 1], 'utf8').replaceAll('\${DEADFLOW_URL:+shared}', url && 'shared')
      .replaceAll('\${DEADFLOW_URL}', url).replaceAll('\${COMPOSE_PROJECT_NAME}', project))
    for (const kind in file) for (const [key, o] of Object.entries(more[kind] ?? {})) file[kind][key] = { ...file[kind][key], ...o }
  }
  const services = Object.values(file.services)
  for (const s of services) {
    if (!raw) s.networks ??= ['default']
    if (Array.isArray(s.networks)) s.networks = Object.fromEntries(s.networks.map(key => [key, null]))
  }
  const used = { networks: services.flatMap(s => Object.keys(s.networks ?? {})), volumes: services.flatMap(s => (s.volumes ?? []).map(v => v.source)) }
  if (args.includes('--all-resources')) for (const kind in used) used[kind].push(...Object.keys(file[kind]))
  for (const kind in used) file[kind] = Object.fromEntries(used[kind].filter(key => !raw || file[kind][key])
    .map(key => [key, { ...file[kind][key], name: file[kind][key]?.name || (raw ? undefined : project + '_' + key) }]))
  console.log(JSON.stringify(file))
}
`, { mode: 0o755 })
// Writes what each test wants, and tries it for real. It ends at the first problem it is given: repeating the same file
// up to the last try proves nothing more, and slows down the suites that run at the same time and wait with a limit.
const parts = join(root, 'parts.mjs')
writeFileSync(parts, `import { cpSync } from 'node:fs'
import { refuses, tryOut } from ${JSON.stringify(join(import.meta.dirname, '..', 'kinds.ts'))}
export default { refuses, tryOut, async configure(folder, fixed, problem) {
  if (problem) throw Error('to correct: ' + problem)
  cpSync(${JSON.stringify(wanted)}, folder + '/.deadflow', { recursive: true })
  return { summary: '', missing: [], stop: '' }
} }
`)
process.env.DEADFLOW_DOCKER = docker
process.env.DEADFLOW_PARTS = parts
const { compose, confined, withDoor } = await import('../compose.ts')
const { flows, init } = await import('../init.ts')

const kinds = ['networks', 'volumes'], signal = new AbortController().signal
const write = (kind: string, key: string, o: object, used = true) =>
  writeFileSync(join(wanted, 'compose.yml'), JSON.stringify({ services: { app: { image: 'a', ...(used && { [kind]: kind === 'volumes' ? [{ type: 'volume', source: key, target: '/data' }] : [key] }) } }, [kind]: { [key]: o } }))

test('a network or a volume can only have a name that is surely of this run', async () => {
  const says = () => confined({ name: 'deadflow-test', flow: wanted, file: 'compose.yml', checkout: source }, signal)
  // All the good ones in one file, because each look at a file starts a program: a problem says which one it is.
  const good = { data: {}, my_data: {}, default: {}, a: { name: 'deadflow-test_data' }, b: { name: 'deadflow-test_cache.v1' }, c: { name: 'deadflow-test_cache.v1_data' }, d: { name: 'deadflow-test_Cache_data' } }
  const keys = Object.keys(good)
  for (const app of [{ image: 'a', networks: keys, volumes: keys.map(source => ({ type: 'volume', source, target: '/' + source })) }, { image: 'a' }]) {
    writeFileSync(join(wanted, 'compose.yml'), JSON.stringify({ services: { app }, networks: good, volumes: good }))
    assert.equal(await says(), undefined)
  }
  const bad = ['shared', 'deadflow-testdata', 'deadflow-test-other_data', 'deadflow-test_', 'deadflow-test__data', 'deadflow-test_cache_data', 'deadflow-test_cache_v1.data', 'deadflow-test_my_data']
  // The cleanup also removes what no service uses.
  for (const kind of kinds) for (const [name, used] of [...bad.map(name => [name, true] as const), ['shared', false] as const]) {
    write(kind, 'my_data', { name }, used)
    const wrong = await says() ?? ''
    assert.ok(wrong.startsWith(`the ${kind.slice(0, -1)} my_data cannot have the name "${name}"`) && wrong.includes('leave out its "name"'), `${kind} ${name}, used: ${used}: ${wrong}`)
  }
})

test('the door to a website respects the names of the project', async () => {
  const flow = join(root, 'site', 'checkout', '.deadflow')
  mkdirSync(flow, { recursive: true })
  const names = async (services: object, networks: object) => {
    writeFileSync(join(flow, 'compose.yml'), JSON.stringify({ services, networks }))
    const s = await withDoor({ name: 'deadflow-test', flow, file: 'compose.yml', checkout: source, url: 'http://localhost:4321' }, 'app', 80, signal)
    const all = JSON.parse((await compose(s, ['config'], { signal })).out).networks as Record<string, { name: string }>
    return { all: Object.fromEntries(Object.entries(all).map(([key, o]) => [key, o.name])), wrong: await confined(s, signal) }
  }
  assert.deepEqual(await names({ app: { image: 'a' } }, {}),
    { all: { default: 'deadflow-test_default', 'deadflow-door': 'deadflow-test_deadflow-door' }, wrong: undefined })
  assert.deepEqual(await names({ app: { image: 'a', networks: ['deadflow-door', 'appnet'] } },
    { 'deadflow-door': { name: '${COMPOSE_PROJECT_NAME}_proxy' }, appnet: { name: '${COMPOSE_PROJECT_NAME}_deadflow-door' } }),
    { all: { 'deadflow-door': 'deadflow-test_proxy', appnet: 'deadflow-test_deadflow-door' }, wrong: undefined })
})

test('init refuses the name of another project before Docker starts or removes anything', async () => {
  const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-C', source, '-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@localhost.invalid', ...args], { stdio: 'ignore' })
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'start')
  writeFileSync(join(wanted, 'qa.md'), 'Use it.\n')
  const web = { kind: 'web', file: 'compose.yml', guide: 'qa.md', app: 'app', port: 80 }
  const api = { kind: 'api', file: 'compose.yml', guide: 'qa.md', app: 'app', client: 'app', can_stop: [] }
  const run = (qa: object) => {
    writeFileSync(join(wanted, 'flow.json'), JSON.stringify({ about: 'x', read: [], flows, delivery: 'merge', tests: { kind: 'compose', file: 'compose.yml', service: 'app' }, qa }))
    writeFileSync(log, '')
    return init(source, signal, () => {})
  }
  const calls = () => readFileSync(log, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l) as string[])
  // The last one is only somebody else's once the website has its address. No service uses them, but the cleanup would remove them.
  for (const kind of kinds) for (const [qa, name] of [[api, 'shared'], [web, '${DEADFLOW_URL:+shared}']] as const) {
    write(kind, 'data', { name }, false)
    await assert.rejects(run(qa), new RegExp(`to correct: compose.yml: the ${kind.slice(0, -1)} data cannot have the name "shared"`))
    assert.ok(calls().length && calls().every(args => args.includes('config')), JSON.stringify(calls()))
    assert.ok(!existsSync(join(source, '.deadflow')))
  }
  // No service of the project uses this network, but the door does.
  writeFileSync(join(wanted, 'compose.yml'), JSON.stringify({ services: { app: { image: 'a' } }, networks: { 'deadflow-door': { name: 'shared' } } }))
  await assert.rejects(run(web), /to correct: compose.yml: the network deadflow-door cannot have the name "shared"/)
  assert.ok(calls().every(args => args.includes('config')), JSON.stringify(calls()))
  // What is started and removed is what was looked at: the same files, with the same address. Nothing answers there, because Docker is simulated.
  write('volumes', 'data', {})
  await assert.rejects(run(web), /to correct: The website does not answer/)
  const site = calls().filter(args => args[args.indexOf('-p') + 1].endsWith('-qa')), last = site.findLastIndex(args => args.includes('config'))
  assert.equal(new Set(site.map(args => args.at(-1))).size, 1, JSON.stringify(site))
  assert.match(site[0].at(-1)!, /^http:\/\/localhost:\d+$/)
  assert.ok(site.slice(last).every(args => args.filter(a => a === '-f').length === 2), JSON.stringify(site))
  assert.deepEqual(['up', 'down'].map(what => site.findIndex(args => args.includes(what)) > last), [true, true])
  // With no address it is the one Compose gives, so a file refused for a website is good for an API: it is tried and handed over.
  write('volumes', 'data', { name: '${DEADFLOW_URL:+shared}' })
  assert.equal((await run(api)).problem, undefined)
  assert.ok(existsSync(join(source, '.deadflow', 'compose.yml')))
  for (const use of ['tests', 'qa']) for (const what of ['config', 'down'])
    assert.ok(calls().some(args => args.includes(what) && args[args.indexOf('-p') + 1].endsWith('-' + use)), `${what} of ${use}`)
})
