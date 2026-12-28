// Runs one program with a clean environment. When cancelled, everything it started ends with it.
import { spawn } from 'node:child_process'

export function requireThat(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}

type Result = { ok: boolean, output: string, error: string }
export type Exec = (cwd: string, executable: string, args: string[], input?: string,
  env?: Record<string, string>) => Promise<Result>

const clean = {
  LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'DeadFlow', GIT_COMMITTER_NAME: 'DeadFlow',
  GIT_AUTHOR_EMAIL: 'deadflow@localhost.invalid', GIT_COMMITTER_EMAIL: 'deadflow@localhost.invalid',
  GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_LITERAL_PATHSPECS: '1'
}

export function executor(signal: AbortSignal): Exec {
  return async (cwd, executable, args, input = '', extra = {}) => {
    signal.throwIfAborted()
    return new Promise<Result>((resolve, reject) => {
      const child = spawn(executable, args, { cwd, env: { ...clean, ...extra }, detached: true,
        stdio: ['pipe','pipe','pipe'] })
      const stop = () => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL') } catch {} } }
      signal.addEventListener('abort', stop, { once: true })
      let size = 0
      const out: Buffer[] = [], err: Buffer[] = []
      function collect(list: Buffer[], data: Buffer) {
        size += data.length
        if (size > 2_000_000) { stop(); return }
        list.push(data)
      }
      child.stdout.on('data', data => collect(out, data))
      child.stderr.on('data', data => collect(err, data))
      child.stdin.on('error', () => {})
      child.once('error', () => reject(Error('could not start ' + executable)))
      child.once('close', code => {
        signal.removeEventListener('abort', stop)
        if (signal.aborted || size > 2_000_000) {
          reject(Error(signal.aborted ? 'it was stopped' : 'its output went over the local limit'))
        } else resolve({ ok: code === 0, output: Buffer.concat(out).toString(), error: Buffer.concat(err).toString() })
      })
      child.stdin.end(input)
    })
  }
}
