// Starts and answers runs:
//   run.ts new REPO "REQUEST"   run.ts resume ID   run.ts approve ID COMMIT
//   run.ts return ID COMMIT "REASON"   run.ts cancel ID
// DEADFLOW_HOOK is the script told about each event, notify.ts if it is not set: it receives the log's path and, on stdin, the number of each new event.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { deliverable } from './deliver.ts'
import { load } from './project.ts'

const here = import.meta.dirname
export const root = process.env.DEADFLOW_RUNS ?? join(homedir(), 'Library/Caches/DeadFlow/runs')

export function create(source: string, request: string) {
  const parts = process.env.DEADFLOW_PARTS ?? join(here, 'real.ts')
  const id = 'r' + Date.now().toString(36).slice(-7)
  const dir = join(root, id), repo = join(dir, 'repo')
  const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { encoding: 'utf8' }).trim()
  const base = git('-C', source, 'rev-parse', 'HEAD')
  // Before anything else: a project that does not say how it is worked on cannot have a run.
  const flow = load(source, base)
  const branch = git('-C', source, 'branch', '--show-current')
  if (flow.delivery !== 'merge' && !branch) throw Error(`${source} is not on a branch, so there is nowhere to open the pull request`)
  mkdirSync(dir, { recursive: true })
  git('clone', '-q', '--no-local', '--single-branch', source, repo)
  // Without a remote nothing can reach the real repository.
  git('-C', repo, 'remote', 'remove', 'origin')
  git('-C', repo, 'checkout', '-q', '-B', 'main', base)
  git('-C', repo, 'checkout', '-q', '-b', `deadflow/${id}`)
  if (flow.delivery !== 'merge') {
    try { deliverable(dir, base, { repository: flow.delivery.repository, branch }) }
    catch (e) { rmSync(dir, { recursive: true, force: true }); throw e }
  }
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ id, request, base, branch, parts, flow }, null, 2))
  return id
}
/** A detached engine outlives whoever started it and writes its own output to engine.log. A second one on the same run leaves by itself. */
export function start(id: string, detached = false) {
  const dir = join(root, id), output = detached ? openSync(join(dir, 'engine.log'), 'a') : 'inherit'
  const engine = spawn(join(here, '../core/build/deadflow'), [join(dir, 'events.jsonl'), id,
    process.env.DEADFLOW_HOOK ?? join(here, 'notify.ts'), join(here, 'flow.ts'), dir],
    { detached, stdio: ['ignore', output, output], env: { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` } })
  if (detached) engine.unref()
  return engine
}
/** The engine polls for this name, so it must appear with its content already inside. */
export function answer(id: string, kind: string, content: string) {
  const file = join(root, id, 'events.jsonl.' + kind)
  writeFileSync(file + '.new', content)
  renameSync(file + '.new', file)
}

if (import.meta.main) {
  const [action, target, text, reason] = process.argv.slice(2)
  const follow = (id: string) => start(id).on('close', code => process.exit(code ?? 1))
  if (action === 'new' && target && text) { const id = create(resolve(target), text); console.log(id); follow(id) }
  else if (action === 'resume' && target) follow(target)
  else if (action === 'approve' && target && text) answer(target, 'approve', text)
  else if (action === 'return' && target && text && reason) answer(target, 'return', `${text}\n${reason}\n`)
  else if (action === 'cancel' && target) answer(target, 'cancel', '')
  else { console.error('usage: run.ts new REPO REQUEST | resume ID | approve ID COMMIT | return ID COMMIT REASON | cancel ID'); process.exit(2) }
}
