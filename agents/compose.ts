// Runs a project's own services with Docker Compose, under a name of this run only: its networks, data and images are nobody else's.
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export type Services = { /** Compose project name. */ name: string, /** The project's .deadflow, from the commit the run starts from. */ flow: string, file: string,
  /** The code under test. */ checkout: string }
export type Result = { code: number | null, out: string, err: string, late: boolean }

const docker = process.env.DEADFLOW_DOCKER ?? '/usr/local/bin/docker'
const command = (s: Services, args: string[]) => ['compose', '--ansi', 'never', '--progress', 'plain', '-p', s.name, '-f', join(s.flow, s.file), ...args]
const options = (s: Services) => ({ cwd: s.flow, env: { HOME: homedir(), PATH: '/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin', DEADFLOW_CHECKOUT: s.checkout, DEADFLOW_PROJECT: s.flow } })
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
