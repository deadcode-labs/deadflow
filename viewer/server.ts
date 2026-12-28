// The web page that shows runs. It only reads: approving, returning and cancelling stay in the terminal.
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { answers } from '../agents/criteria.ts'
import { root } from '../agents/run.ts'
import { clean, describe, events, known, repository, runs, saved, state } from '../agents/state.ts'
import { board } from './board.ts'

const files: Record<string, [string, string]> = {
  '/': ['page.html', 'text/html'], '/page.js': ['page.js', 'text/javascript'], '/page.css': ['page.css', 'text/css']
}
const headers = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store'
}
class Missing extends Error {}

// A project says what it is in "about", and its name comes first there. Runs from before that have none.
const project = (id: string) => saved(id).flow?.about?.split(/[,.:;(]/)[0].trim().slice(0, 40) || undefined

function list() {
  return runs().map(id => {
    const { name, all } = state(id)
    const stages = all.filter(e => e.kind === 'stage.started')
    return { id, state: name, project: project(id), request: saved(id).request, at: all[0]?.at_ms, stage: stages.at(-1)?.stage,
      summary: all.findLast(e => e.kind === 'analysis.done')?.note.replace(/^\w+, \w+: /, '') }
  })
}

function detail(id: string) {
  const d = describe(id), all = events(id), run = saved(id)
  const type = all.findLast(e => e.kind === 'analysis.done')?.note.split(',')[0]
  const required = d.checks?.split(',') ?? ['tests', 'review', 'qa']
  // The log says which checks are needed; the project's configuration, which ones go side by side.
  const declared = (type && (run.flow?.flows as Record<string, (string | string[])[]> | undefined)?.[type] || ['tests', ['review', 'qa']]).map(s => [s].flat())
  const groups = declared.map(g => g.filter(s => required.includes(s))).filter(g => g.length)
  return {
    id, project: project(id), request: d.request, state: d.state, branch: run.branch, base: run.base,
    board: board(all, d.engine_running, groups), criteria: answers(all, '-').map(c => ({ id: c.id, text: c.line.slice(c.id.length + 2) })),
    approving: d.approving, app: d.app, result: d.result, error: d.error, commit: d.commit,
    log: all.map(e => ({ at: e.at_ms, stage: e.stage, kind: e.kind, commit: e.commit, note: e.note }))
  }
}

/**
 * Agents write where a run works, a clone in old ones, so nothing in it is trusted: not its configuration, which can name programs to run,
 * nor what it says a commit holds. The two versions are copied to a repository of our own, where Git works out
 * the name of everything it receives, and compared there.
 */
async function diff(id: string, commit: string) {
  if (!events(id).some(e => e.kind === 'commit' && e.commit === commit)) throw new Missing('that run has no such version')
  const own = mkdtempSync(join(tmpdir(), 'deadflow-diff-')), { base } = saved(id)
  const git = async (...args: string[]) => (await promisify(execFile)('/usr/bin/git', ['--git-dir', own, ...args], { maxBuffer: 20_000_000, env: { PATH: '/usr/bin:/bin',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0' } })).stdout
  try {
    await git('init', '-q', '--bare')
    await git('fetch', '-q', '--no-tags', '--no-auto-maintenance', '--depth=1', repository(id), base, commit)
    return await git('diff', '--no-color', base, commit, '--')
  } finally { rmSync(own, { recursive: true, force: true }) }
}

export function viewer(): Server {
  return createServer(async (request, response) => {
    const send = (code: number, type: string, body: string) => { response.writeHead(code, { ...headers, 'content-type': `${type}; charset=utf-8` }); response.end(body) }
    // Notes come from models and from the project's own output: what can hide or reorder text is taken out here.
    const json = (code: number, value: unknown) => send(code, 'application/json', JSON.stringify(value, (_, v) => typeof v === 'string' ? clean(v) : v))
    try {
      // Another site can point its own name at this address. Its requests would arrive with that name.
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host ?? '')) return json(403, { error: 'only this computer can open it' })
      if (request.method !== 'GET') return json(405, { error: 'this page only reads' })
      const { pathname } = new URL(request.url ?? '/', 'http://localhost'), file = files[pathname]
      if (file) return send(200, file[1], readFileSync(join(import.meta.dirname, file[0]), 'utf8'))
      if (pathname === '/api/runs') return json(200, list())
      const [, id, commit] = pathname.match(/^\/api\/runs\/([a-z0-9]+)(?:\/diff\/([0-9a-f]{40}))?$/) ?? []
      if (!id) throw new Missing('there is nothing here')
      try { known(id) } catch (e) { throw new Missing((e as Error).message) }
      return json(200, commit ? { diff: await diff(id, commit) } : detail(id))
    } catch (e) { json(e instanceof Missing ? 404 : 500, { error: (e as Error).message }) }
  })
}

/** Only this computer can reach it. If the usual port is taken, any free one will do. */
export function serve(port = 4310): Promise<{ server: Server, url: string }> {
  return new Promise((done, fail) => {
    const server = viewer()
    server.once('error', (e: NodeJS.ErrnoException) => e.code === 'EADDRINUSE' && port ? serve(0).then(done, fail) : fail(e))
    server.listen(port, '127.0.0.1', () => done({ server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/` }))
  })
}
