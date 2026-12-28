// What DeadFlow knows how to do for each kind of tests and QA a project can declare in .deadflow/flow.json.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import type { ToolCall, Server } from './codex.ts'
import { compose, withServices, type Result, type Services } from './compose.ts'
import { executor } from './exec.ts'
import type { Context } from './flow.ts'
import { bundleId, packageApp } from './package.ts'
import { checkout } from './project.ts'
import { checkSuite } from './swift.ts'

type Outcome = { passed: boolean, report: string }
/** What a tester gets to work with: the only tools it has, how to use them, and what its calls must show for a pass to count. */
export type Bench = { cwd: string, server: Server, instructions: string, doubt: (calls: ToolCall[]) => string | undefined }

/** Output of builds and tests without the lines that only say it advanced, nor repeated ones. */
const useful = (output: string) => [...new Set(output.split('\n').filter(l =>
  !/^\[\d+\/\d+\] |^\d+\] (Compiling|Emitting)|^Building for| (started\.|passed after .*)$|^Test (Case|Suite) .* (started|passed)|^PASS /.test(l)))].join('\n')
const tail = (text: string, length: number) => text.length > length ? `[… ${text.length - length} characters left out …]\n${text.slice(-length)}` : text

const appHome = (c: Context, commit: string) => join(c.run.dir, 'apps', commit.slice(0, 8))
const pack = (c: Context, script: string, commit: string) => packageApp(executor(AbortSignal.any([c.signal, AbortSignal.timeout(600_000)])),
  checkout(c.repo, commit, join(c.run.dir, 'package')), script, appHome(c, commit), c.run.id, commit)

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

export async function runTests(c: Context, commit: string): Promise<Outcome> {
  const { tests, qa } = c.project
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
  const [suite, app] = await Promise.all([
    checkSuite(executor(signal), checkout(c.repo, commit, join(c.run.dir, 'tests')), tests.folder),
    qa.kind === 'mac-app' ? pack(c, qa.package, commit) : { rejected: undefined, output: undefined }])
  if (!suite.passed && suite.cause !== 'code' && !/error:/.test(suite.output)) throw Error(`the tests could not run: ${suite.reason ?? suite.output.slice(-500)}`)
  const failures = [...(suite.passed ? [] : ['Tests:\n' + useful(suite.output)]), ...(app.rejected ? [`Packaging: ${app.rejected}\n${useful(app.output ?? '')}`] : [])]
  return { passed: !failures.length, report: failures.join('\n\n') || `${suite.count} tests passed${qa.kind === 'mac-app' ? '; app packaged' : ''}` }
}

/** Prepares what has to be tested, lets `use` work with it and removes it. Text means it could not even start, because of the code. */
export async function withBench<T>(c: Context, commit: string, use: (bench: Bench) => Promise<T>): Promise<T | string> {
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
        server: { name: 'api', command: process.execPath, args: [join(import.meta.dirname, 'api-tools.ts'), JSON.stringify({ services: s, client: qa.client, can_stop: qa.can_stop })],
          tools: ['run_script', 'logs'] },
        instructions: 'Use only the api tools: run_script runs your own JavaScript as a client of the service, on the only network it can reach. ' +
          'It is a disposable copy with its own data. Print the answers and frames you base your verdict on, with the time each one took when that matters, and cite them as evidence.' })
    })
  }
  // Already packaged with the tests; this only confirms that the app is intact.
  const { app, rejected } = await pack(c, qa.package, commit)
  if (!app) throw Error('no app to test: ' + rejected)
  const bundle = bundleId(c.run.id, commit)
  // The app is not our child, so nothing closes it when we are cancelled. Matches only programs in this run's own folder.
  const closeApps = () => { spawnSync('/usr/bin/pkill', ['-f', join(c.run.dir, 'apps') + '/']) }
  closeApps()
  process.once('exit', closeApps)
  try {
    return await use({ cwd: appHome(c, commit), doubt: calls => trustworthy(calls, bundle),
      server: { name: 'fingertip', command: '/Applications/Fingertip.app/Contents/Resources/fingertip-mcp', args: [],
        tools: ['connect', 'end_test', 'read_screen', 'screenshot', 'tap', 'type_text', 'erase_text', 'press_button', 'submit',
          'select', 'set_value', 'toggle', 'scroll', 'wait_for', 'relaunch_app', 'list_windows'] },
      instructions: `Use only the fingertip tools and only this app: connect with bundle_id "${bundle}", app_path "${app}" and test "deadflow-${c.run.id}".
Every action returns what changed on screen; act by alias, do not read the screen again after each one. If an alias is refused, use the new one from the reply.
Try lists longer than the window where the request touches one. Close with end_test.` })
  } finally {
    closeApps()
    process.off('exit', closeApps)
  }
}

const completed = (calls: ToolCall[]) => calls.filter(call => call.status === 'completed' && !call.error && !call.result?.isError)
/** A pass counts only if the calls show that this app, and no other, was really used. */
export function trustworthy(calls: ToolCall[], bundle: string): string | undefined {
  const done = completed(calls)
  if (!done.some(call => call.tool === 'connect')) return 'QA never connected to the app'
  if (calls.some(call => call.arguments?.bundle_id && call.arguments.bundle_id !== bundle)) return 'QA tried to use another app'
  if (!done.some(call => ['tap', 'select', 'submit', 'press_button'].includes(call.tool))) return 'QA never acted on the app'
  if (!done.some(call => call.tool === 'end_test')) return 'QA left no closed test as evidence'
}
/** The first line of each answer is written by our tool from the connections it saw, not by the script. */
export function reached(calls: ToolCall[], app: string): string | undefined {
  if (!completed(calls).some(call => call.tool === 'run_script' && String(call.result?.content?.[0]?.text).split('\n')[0].match(`^reached: (.*, )?${app}:`)))
    return 'QA never reached the service'
}
