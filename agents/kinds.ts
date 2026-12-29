// What DeadFlow knows how to do for each kind of tests and QA a project can declare in .deadflow/flow.json.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import type { ToolCall, Server } from './codex.ts'
import { address, compose, confined, dockerAnswers, door, withDoor, withServices, type Result, type Services } from './compose.ts'
import { executor } from './exec.ts'
import type { Context } from './flow.ts'
import { withKymo } from './kymo.ts'
import { bundleId, packageApp, packageFolder, packageForSimulator } from './package.ts'
import { checkout, type Project } from './project.ts'
import { withSimulator } from './simulator.ts'
import { checkScript, checkSuite } from './swift.ts'
import { acted, builtin, names, reached, serve, trustworthy, visited } from './tools.ts'

type Outcome = { passed: boolean, report: string }
/** What a tester gets to work with: the only servers it has, how to use them, and what its calls must show for a pass to count. */
export type Bench = { cwd: string, servers: Server[], instructions: string, /** Where a website answers. */ url?: string, doubt: (calls: ToolCall[]) => string | undefined }

/** Output of builds and tests without the lines that only say it advanced, nor repeated ones. */
const useful = (output: string) => [...new Set(output.split('\n').filter(l =>
  !/^\[\d+\/\d+\] |^\d+\] (Compiling|Emitting)|^Building for| (started\.|passed after .*)$|^Test (Case|Suite) .* (started|passed)|^PASS /.test(l)))].join('\n')
const tail = (text: string, length: number) => text.length > length ? `[… ${text.length - length} characters left out …]\n${text.slice(-length)}` : text

const appHome = (c: Context, commit: string) => join(c.run.dir, 'apps', commit.slice(0, 8))
type Packable = Extract<Project['qa'], { package: string }>
type Pack = { app?: string, home?: string, bundle?: string, folder?: string, rejected?: string, output?: string }
async function pack(c: Context, qa: Packable, commit: string): Promise<Pack> {
  const exec = executor(AbortSignal.any([c.signal, AbortSignal.timeout(600_000)])), tree = checkout(c.repo, commit, join(c.run.dir, 'package')), target = appHome(c, commit), { network } = c.project
  if (qa.kind === 'ios-app') return packageForSimulator(exec, tree, qa.package, target, network)
  if (qa.kind === 'build') return packageFolder(exec, tree, qa.package, target, network)
  const short = [qa.tool ?? []].flat().some(t => typeof t === 'object' && names(t, 'home'))
  return { ...await packageApp(exec, tree, qa.package, target, c.run.id, commit, network, short), bundle: bundleId(c.run.id, commit) }
}

/** The recipe comes from the commit where the run started; only the code under test comes from the new one. */
const services = (c: Context, commit: string, file: string, use: 'tests' | 'qa'): Services => ({
  name: `deadflow-${c.run.id}-${use}`, file, checkout: checkout(c.repo, commit, join(c.run.dir, use)),
  flow: join(checkout(c.repo, c.run.base, join(c.run.dir, 'project-' + use)), '.deadflow') })
// Said by Docker, npm or the network, not by the code under test.
const elsewhere = /ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|failed to resolve|Cannot connect to the Docker daemon|no space left|error response from daemon|TLS handshake|dependency failed to start|failed to solve: (?!process)/i
/** Only a failure that points to the code costs a round; any other ends the attempt, which can be resumed. */
function blame(what: string, r: Result, output: string) {
  if (!output.trim() || elsewhere.test(r.err)) throw Error(`${what}: ${(r.err.trim() || 'no output').slice(-1000)}`)
  return `${what}${r.late ? ', it never ended' : ''}:\n${tail(useful(output), 20_000)}`
}
async function build(s: Services, service: string, signal: AbortSignal) {
  const r = await compose(s, ['build', service], { signal })
  signal.throwIfAborted()
  return r.code ? blame('It does not build', r, r.err) : undefined
}

async function runSuite(c: Context, commit: string): Promise<Outcome> {
  const { tests, network } = c.project
  if (tests.kind === 'compose') {
    const s = services(c, commit, tests.file, 'tests')
    return withServices(s, c.signal, async () => {
      const broken = await build(s, tests.service, c.signal)
      if (broken) return { passed: false, report: broken }
      const r = await compose(s, ['run', '--rm', '-T', tests.service], { signal: c.signal, seconds: 900 })
      c.signal.throwIfAborted()
      if (r.code !== 0) return { passed: false, report: blame('The tests failed', r, r.out) }
      return { passed: true, report: r.out.split('\n').filter(l => /^(== |Tests:)/.test(l)).join('\n') || 'tests passed' }
    })
  }
  const signal = AbortSignal.any([c.signal, AbortSignal.timeout(600_000)])
  const tree = checkout(c.repo, commit, join(c.run.dir, 'tests'))
  const suite = await (tests.kind === 'swift' ? checkSuite(executor(signal), tree, tests.folder, network) : checkScript(executor(signal), tree, tests.run, network))
  if (!suite.passed && suite.cause !== 'code' && !/error:/.test(suite.output)) throw Error(`the tests could not run: ${suite.reason ?? suite.output.slice(-500)}`)
  return suite.passed ? { passed: true, report: tests.kind === 'swift' ? `${suite.count} tests passed` : 'tests passed' } : { passed: false, report: 'Tests:\n' + useful(suite.output) }
}
/** What QA will use is packaged with the tests, so a version that cannot be packaged does not reach the review. */
export async function runTests(c: Context, commit: string): Promise<Outcome> {
  const { qa } = c.project
  if (!('package' in qa)) return runSuite(c, commit)
  const [suite, app] = await Promise.all([runSuite(c, commit), pack(c, qa, commit)])
  if (!app.rejected) return suite.passed ? { ...suite, report: `${suite.report}; ${qa.kind === 'build' ? 'result' : 'app'} packaged` } : suite
  return { passed: false, report: [...(suite.passed ? [] : [suite.report]), `Packaging: ${app.rejected}\n${useful(app.output ?? '')}`].join('\n\n') }
}

/** Websites that `refuses` has looked at: they are tried with the same address and the same files, so with the same names. */
const looked = new WeakMap<Context, Services>()
/** Prepares what has to be tested, lets `use` work with it and removes it. Text means it could not even start, because of the code.
 * Without a tester, its private browser is not opened. */
export async function withBench<T>(c: Context, commit: string, use: (bench: Bench) => Promise<T>, tester = true): Promise<T | string> {
  const { qa } = c.project
  if (qa.kind === 'api') {
    const s = services(c, commit, qa.file, 'qa')
    return withServices(s, c.signal, async () => {
      const [broken, client] = await Promise.all([build(s, qa.app, c.signal),
        compose(s, ['--profile', '*', 'pull', '--policy', 'missing', '--ignore-buildable', qa.client], { signal: c.signal })])
      if (broken) return broken
      if (client.code) throw Error('there is nowhere to run the tester\'s scripts: ' + client.err.slice(-1000))
      const r = await compose(s, ['up', '-d', '--wait', '--wait-timeout', '180', qa.app], { signal: c.signal })
      c.signal.throwIfAborted()
      if (r.code) return blame('The service does not start', r, (await compose(s, ['logs', '--no-color', '--no-log-prefix', '--tail', '80', qa.app])).out)
      return use({ cwd: s.flow, doubt: calls => reached(calls, qa.app),
        servers: [{ name: 'api', command: process.execPath, args: [join(import.meta.dirname, 'api-tools.ts'), JSON.stringify({ services: s, client: qa.client, can_stop: qa.can_stop })],
          tools: ['run_script', 'logs'] }],
        instructions: 'Use only the api tools: run_script runs your own JavaScript as a client of the service, on the only network it can reach. ' +
          'It is a disposable copy with its own data. Print the answers and frames you base your verdict on, with the time each one took when that matters, and cite them as evidence.' })
    })
  }
  const run = c.run.id, brought = qa.kind === 'build' ? undefined : builtin[qa.kind]
  const tools = [qa.tool ?? []].flat().map(t => typeof t === 'object' ? t : brought!)
  if (!tools.length) tools.push(brought!)
  /** The checks that know what the calls mean are only for the tool DeadFlow brings, and where there are others it may go unused. */
  const bench = (values: Record<string, string>, cwd: string, known: Bench['doubt'] = () => undefined): Bench => {
    const ready = tools.map(t => serve(t, { ...values, run }))
    return { cwd, servers: ready.map(r => r.server), instructions: ready.map(r => r.instructions).join('\n\n'), doubt: calls => {
      const own = calls.filter(call => brought && tools.includes(brought) && call.server === brought.name)
      return (own.length || tools.length === 1 && tools[0] === brought ? known(own) : undefined) ?? acted(calls, tools)
    } }
  }
  if (qa.kind === 'web') {
    const s = looked.get(c) ?? await withDoor({ ...services(c, commit, qa.file, 'qa'), url: await address() }, qa.app, qa.port, c.signal), url = s.url!
    return withServices(s, c.signal, async () => {
      const broken = await build(s, qa.app, c.signal)
      if (broken) return broken
      const r = await compose(s, ['up', '-d', '--wait', '--wait-timeout', '180', qa.app, door], { signal: c.signal })
      c.signal.throwIfAborted()
      if (r.code) return blame('The website does not start', r, (await compose(s, ['logs', '--no-color', '--no-log-prefix', '--tail', '80', qa.app])).out)
      if (!tester || !tools.includes(builtin.web)) return use({ ...bench({ url }, s.flow), url })
      return withKymo(executor(c.signal), run, browser => use(bench({ url, browser }, s.flow, calls => visited(calls, url))))
    })
  }
  // Already packaged with the tests; this only confirms that it is intact.
  const { app = '', bundle = '', home: data = '', folder = '', rejected } = await pack(c, qa, commit)
  if (rejected) throw Error('nothing to test: ' + rejected)
  const home = appHome(c, commit)
  if (qa.kind === 'ios-app') return withSimulator(executor(c.signal), run, qa.device, app, udid =>
    use(bench({ app, bundle_id: bundle, udid }, home, calls => trustworthy(calls, bundle, udid))))
  // The app is not our child, so nothing closes it when we are cancelled. Matches only programs in this run's own folder.
  const closeApps = () => { spawnSync('/usr/bin/pkill', ['-f', join(c.run.dir, 'apps') + '/']) }
  closeApps()
  process.once('exit', closeApps)
  try {
    return await use(qa.kind === 'build' ? bench({ folder }, home)
      : bench({ app, bundle_id: bundle, home: data }, home, calls => trustworthy(calls, bundle)))
  } finally {
    closeApps()
    process.off('exit', closeApps)
  }
}

/** For `deadflow init`: what the Compose files of this commit, which a model wrote, ask from this Mac and cannot have. Docker does not have to be running. */
export async function refuses(c: Context, commit: string): Promise<string | undefined> {
  const { tests, qa } = c.project
  const wrong = async (s: Services) => { const why = await confined(s, c.signal); return why && `${s.file}: ${why}` }
  // Each one as it will be started, also when they share the file: what it asks for can depend on the variables it gets.
  const early = 'file' in tests ? await wrong(services(c, commit, tests.file, 'tests')) : undefined
  if (early || !('file' in qa)) return early
  const s = services(c, commit, qa.file, 'qa')
  if (qa.kind !== 'web') return wrong(s)
  const site = { ...s, url: await address() }, alone = await wrong(site)
  if (alone) return alone
  // Again with the door, as it will be started: it uses a network that the project's file can also declare.
  let open
  try { open = await withDoor(site, qa.app, qa.port, c.signal) } catch (e) { return `${qa.file}: ${(e as Error).message}` }
  const together = await wrong(open)
  if (!together) looked.set(c, open)
  return together
}
/** For `deadflow init`: whether the configuration of this commit works, with no model using the result.
 * An error means that it cannot be known here and now. */
export async function tryOut(c: Context, commit: string): Promise<Outcome> {
  const { tests, qa } = c.project
  if (('file' in tests || 'file' in qa) && !(await dockerAnswers(c.signal))) throw Error('Docker is not running, and this project needs it. Open it and try again')
  const suite = runTests(c, commit)
  const starts = async (): Promise<Outcome> => {
    // The app of a Mac is already packaged with the tests.
    if (!['api', 'web', 'ios-app'].includes(qa.kind)) return { passed: true, report: '' }
    // Both package it in the same folder.
    if (qa.kind === 'ios-app' && !(await suite).passed) return { passed: true, report: '' }
    const broken = await withBench(c, commit, async ({ url }) => {
      if (!url) return
      const answer = await fetch(url, { redirect: 'manual', signal: AbortSignal.any([c.signal, AbortSignal.timeout(30_000)]) }).catch((e: Error) => e)
      return answer instanceof Error ? `The website does not answer on the port of "qa": ${answer.message}` : answer.status >= 500 ? `The website answers ${answer.status}` : undefined
    }, false)
    return { passed: !broken, report: broken ?? (qa.kind === 'ios-app' ? 'the app installs in a simulator' : 'the service starts and is healthy') }
  }
  const settled = await Promise.allSettled([suite, starts()])
  c.signal.throwIfAborted()
  const all = settled.map(r => r.status === 'fulfilled' ? r.value : { passed: false, report: (r.reason as Error).message })
  const passed = all.every(r => r.passed)
  return { passed, report: all.filter(r => r.passed === passed && r.report).map(r => r.report).join(passed ? '; ' : '\n\n') }
}
