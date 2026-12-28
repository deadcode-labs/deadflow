// Runs a project's own services with Docker Compose, under a name of this run only: its networks, data and images are nobody else's.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export type Services = { /** Compose project name. */ name: string, /** The project's .deadflow, from the commit the run starts from. */ flow: string, file: string,
  /** The code under test. */ checkout: string
  /** A Compose file of ours, added to the project's. */ extra?: string, /** Where the person's side sees the website. */ url?: string }
export type Result = { code: number | null, out: string, err: string, late: boolean }

const docker = process.env.DEADFLOW_DOCKER ?? '/usr/local/bin/docker'
const command = (s: Services, args: string[]) => ['compose', '--ansi', 'never', '--progress', 'plain', '-p', s.name, '-f', join(s.flow, s.file),
  ...(s.extra ? ['-f', s.extra] : []), ...args]
const options = (s: Services) => ({ cwd: s.flow, env: { HOME: homedir(), PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin', DEADFLOW_CHECKOUT: s.checkout, DEADFLOW_PROJECT: s.flow, DEADFLOW_URL: s.url ?? '' } })
const LIMIT = 4_000_000

type Options = { seconds?: number, signal?: AbortSignal, /** Sees each line of the error output; what it returns is written to the input. */ answer?: (line: string) => Promise<string | undefined> }
export function compose(s: Services, args: string[], { seconds = 600, signal, answer }: Options = {}) {
  return new Promise<Result>((done, fail) => {
    const child = spawn(docker, command(s, args), { ...options(s), stdio: ['pipe', 'pipe', 'pipe'] })
    const r: Result = { code: null, out: '', err: '', late: false }
    const timer = setTimeout(() => { r.late = true; child.kill() }, seconds * 1000)
    const stop = () => { child.kill() }
    signal?.addEventListener('abort', stop, { once: true })
    // The end of a long output says more than its beginning.
    child.stdout.setEncoding('utf8').on('data', d => { r.out = (r.out + d).slice(-LIMIT) })
    child.stderr.setEncoding('utf8').on('data', d => { r.err = (r.err + d).slice(-LIMIT) })
    child.stdin.on('error', () => {})
    if (answer) createInterface({ input: child.stderr }).on('line', line => { void answer(line).then(text => { if (text) child.stdin.write(text) }) })
    else child.stdin.end()
    child.on('error', fail)
    child.on('close', code => { clearTimeout(timer); signal?.removeEventListener('abort', stop); done({ ...r, code }) })
  })
}
const removal = ['down', '-v', '--remove-orphans', '--rmi', 'local', '--timeout', '1']

/** Gives `use` a clean set of services and removes everything afterwards, also when this process is told to stop. */
export async function withServices<T>(s: Services, signal: AbortSignal, use: () => Promise<T>) {
  // In a group of its own, so it finishes even when the engine kills ours.
  const abandon = () => { spawn(docker, command(s, removal), { ...options(s), detached: true, stdio: 'ignore' }).unref() }
  await compose(s, removal, { signal })
  process.once('exit', abandon)
  try { return await use() }
  finally {
    await compose(s, removal)
    process.off('exit', abandon)
  }
}

export const door = 'deadflow-door'
/** Lets this Mac, and nobody else, reach one port of a service whose network is closed. Ours forwards what comes in; the code under test still cannot get out. */
export async function withDoor(s: Services, app: string, port: number, signal: AbortSignal): Promise<Services> {
  const r = await compose(s, ['config', '--format', 'json'], { signal })
  signal.throwIfAborted()
  if (r.code) throw Error('the Compose file cannot be read: ' + r.err.slice(-1000))
  const networks = Object.keys(JSON.parse(r.out).services?.[app]?.networks ?? {})
  if (!networks.length) throw Error(`the Compose file has no service ${app} with a network`)
  const free = await new Promise<number>((done, fail) => {
    const probe = createServer().on('error', fail).listen(0, '127.0.0.1', () => { const { port } = probe.address() as { port: number }; probe.close(() => done(port)) })
  })
  const forward = `const net = require('node:net')
net.createServer(a => { const b = net.connect(${port}, ${JSON.stringify(app)}); for (const [x, y] of [[a, b], [b, a]]) { x.on('error', () => y.destroy()); x.pipe(y) } }).listen(8080)`
  const extra = join(s.flow, '..', '..', door + '.json')
  writeFileSync(extra, JSON.stringify({
    services: { [door]: { image: 'node:22-bookworm-slim', init: true, command: ['node', '-e', forward], ports: [`127.0.0.1:${free}:8080`], networks: [...networks, door],
      healthcheck: { test: ['CMD', 'node', '-e', "require('node:net').connect(8080, () => process.exit(0)).on('error', () => process.exit(1))"], interval: '1s', retries: 30 } } },
    networks: { [door]: {} }
  }))
  return { ...s, extra, url: `http://localhost:${free}` }
}
