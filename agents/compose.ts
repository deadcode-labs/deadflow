// Runs a project's own services with Docker Compose, under a name of this run only: its networks, data and images are nobody else's.
import { spawn } from 'node:child_process'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'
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
/** Where this Mac could see a website: on a port that is free now. */
export async function address() {
  const free = await new Promise<number>((done, fail) => {
    const probe = createServer().on('error', fail).listen(0, '127.0.0.1', () => { const { port } = probe.address() as { port: number }; probe.close(() => done(port)) })
  })
  return `http://localhost:${free}`
}
/** Lets this Mac, and nobody else, reach one port of a service whose network is closed. Ours forwards what comes in; the code under test still cannot get out. */
export async function withDoor(s: Services & { url: string }, app: string, port: number, signal: AbortSignal): Promise<Services> {
  const r = await compose(s, ['config', '--format', 'json'], { signal })
  signal.throwIfAborted()
  if (r.code) throw Error('the Compose file cannot be read: ' + r.err.slice(-1000))
  const networks = Object.keys(JSON.parse(r.out).services?.[app]?.networks ?? {})
  if (!networks.length) throw Error(`the Compose file has no service ${app} with a network`)
  const forward = `const net = require('node:net')
net.createServer(a => { const b = net.connect(${port}, ${JSON.stringify(app)}); for (const [x, y] of [[a, b], [b, a]]) { x.on('error', () => y.destroy()); x.pipe(y) } }).listen(8080)`
  const extra = join(s.flow, '..', '..', door + '.json')
  writeFileSync(extra, JSON.stringify({
    services: { [door]: { image: 'node:22-bookworm-slim', init: true, command: ['node', '-e', forward], ports: [`127.0.0.1:${new URL(s.url).port}:8080`], networks: [...new Set([...networks, door])],
      healthcheck: { test: ['CMD', 'node', '-e', "require('node:net').connect(8080, () => process.exit(0)).on('error', () => process.exit(1))"], interval: '1s', retries: 30 } } },
    networks: { [door]: {} }
  }))
  return { ...s, extra }
}

export const dockerAnswers = (signal: AbortSignal) => new Promise<boolean>(done => {
  const child = spawn(docker, ['version'], { stdio: 'ignore', signal, timeout: 15_000, env: { HOME: homedir(), PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin' } })
  child.on('error', () => done(false)).on('close', code => done(code === 0))
})
const plain = new Set(['image', 'build', 'command', 'entrypoint', 'environment', 'healthcheck', 'depends_on', 'networks', 'profiles', 'init', 'tmpfs', 'volumes', 'working_dir',
  'user', 'restart', 'stop_signal', 'stop_grace_period', 'hostname', 'expose', 'platform', 'labels', 'read_only', 'shm_size', 'ulimits', 'mem_limit', 'cpus', 'pull_policy'])
const buildable = new Set(['context', 'dockerfile', 'dockerfile_inline', 'target', 'args'])
/** What a Compose file nobody has looked at yet asks from this Mac beyond containers of its own, or nothing. Only known keys are let through. */
export async function confined(s: Services, signal: AbortSignal): Promise<string | undefined> {
  // These bring in other files, and what they bring no longer shows below.
  const text = readFileSync(join(s.flow, s.file), 'utf8'), brings = text.match(/\b(env_file|extends|include)\b/)
  // YAML can also write a letter as an escape, or a word in two lines, which would hide those names.
  if (/\\[xuU]|\w\\\r?\n/.test(text)) return 'it cannot use escapes such as \\x or \\u, nor break a word with a backslash'
  if (brings) return `it cannot use "${brings[1]}"`
  // Without --all-resources it leaves out what no service uses, and the cleanup removes that too.
  const config = ['--profile', '*', 'config', '--all-resources', '--format', 'json'], r = await compose(s, config, { signal })
  signal.throwIfAborted()
  if (r.code) return 'Compose cannot read it: ' + r.err.slice(-1000)
  type Volume = { type: string, source?: string }
  type Service = Record<string, unknown> & { build?: Record<string, string>, volumes?: Volume[] }
  type Named = Record<string, { /** The one it has in Docker, also when Compose chose it. */ name?: string } | null>
  const { services = {}, networks = {}, volumes = {}, ...others } = JSON.parse(r.out) as { services?: Record<string, Service>, networks?: Named, volumes?: Named }
  const roots = [s.flow, s.checkout].map(f => realpathSync(f))
  // Where it really is: the project can have links to other places.
  const ours = (path: string) => { try { const real = realpathSync(path); return roots.some(f => real === f || real.startsWith(f + sep)) } catch { return false } }
  const given = (o: object) => Object.entries(o).filter(([, v]) => v !== null && v !== false).map(([k]) => k)
  for (const key of given(others)) if (key !== 'name' && !key.startsWith('x-')) return `it cannot use "${key}"`
  for (const [kind, all, known] of [['network', networks, ['name', 'internal', 'ipam']], ['volume', volumes, ['name']]] as const)
    for (const [name, o] of Object.entries(all)) {
      for (const key of given(o ?? {})) if (!(known as readonly string[]).includes(key)) return `the ${kind} ${name} cannot use "${key}"`
      // Any other could be somebody else's, and the cleanup would remove it. a_b_c is the b_c of a, and also the c of a_b.
      // But a_b.x_c is only of a: what comes before its second _ cannot be the name of a project.
      const rest = o?.name?.startsWith(s.name + '_') ? o.name.slice(s.name.length + 1) : ''
      let own = rest !== '' && !/^[a-z0-9_-]*_./.test(rest)
      if (!own && rest === name) {
        // Only Compose may choose one of those. Without normalizing, it shows just the names that the file gives;
        // the default network is then missing, which its consistency check, already passed above, would not accept.
        const raw = await compose(s, [...config, '--no-normalize', '--no-consistency'], { signal })
        signal.throwIfAborted()
        if (raw.code) return 'Compose cannot read it: ' + raw.err.slice(-1000)
        const written = JSON.parse(raw.out)[kind + 's']?.[name]
        own = written !== undefined && !written?.name
      }
      if (!own) return `the ${kind} ${name} cannot have the name "${o?.name ?? ''}", which could be of another project: leave out its "name", and Compose gives it one of this run`
    }
  for (const [name, service] of Object.entries(services)) {
    // The door is ours, and its port is the only one that is published.
    for (const key of given(service)) if (!plain.has(key) && !(s.extra && name === door && key === 'ports')) return `the service ${name} cannot use "${key}"`
    for (const key of given(service.build ?? {})) if (!buildable.has(key)) return `the build of ${name} cannot use "${key}"`
    if (service.build && !ours(service.build.context ?? '')) return `the service ${name} has to build from DEADFLOW_CHECKOUT or DEADFLOW_PROJECT`
    if (service.build && !service.build.dockerfile_inline && !ours(resolve(service.build.context, service.build.dockerfile ?? 'Dockerfile'))) return `the Dockerfile of ${name} has to be a file in DEADFLOW_CHECKOUT or DEADFLOW_PROJECT`
    if (service.volumes?.some(v => !['volume', 'tmpfs'].includes(v.type))) return `the service ${name} cannot mount folders of the Mac`
  }
}
