// deadflow init: writes the .deadflow folder of a project and tries it before handing it over.
// Everything happens in a temporary worktree of the last commit. The project only receives the folder, uncommitted, for the person to look at.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readSync, closeSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context, Parts } from './flow.ts'
import { checkout, load, type Project } from './project.ts'
import { removeWorktree, repositoryOf } from './run.ts'

/** What Claude answers: `stop` says why no configuration can work, and is empty otherwise. */
export type Setup = { summary: string, missing: string[], stop: string }
export type Result = { repo: string, /** Whether the folder was there before; then it is only tried. */ existing: boolean, files: string[],
  summary: string, missing: string[], dirty: boolean, /** What was tried and passed. */ tried?: string, /** Why it is not known to work. */ problem?: string }

const MAX_TRIES = 5
export const flows: Project['flows'] = {
  bug: ['tests', 'review', 'qa', 'approval'], feature: ['tests', 'review', 'qa', 'approval'], task: ['tests', 'review', 'approval']
}
/** A pull request if the project lives on GitHub. */
export function deliveryFor(origin: string): Project['delivery'] {
  const [, repository] = origin.match(/^(?:https:\/\/(?:[^/@]*@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([^/]+\/[^/]+?)(?:\.git)?\/?$/) ?? []
  return repository ? { kind: 'pull-request', repository } : 'merge'
}
/** What the person decides, not a model, whatever it wrote. */
function settled(project: Project, delivery: Project['delivery']) {
  if (!isDeepStrictEqual(project.flows, flows)) throw Error(`"flows" has to be exactly ${JSON.stringify(flows)}`)
  if (!isDeepStrictEqual(project.delivery, delivery)) throw Error(`"delivery" has to be exactly ${JSON.stringify(delivery)}`)
  if ('tool' in project.qa && [project.qa.tool ?? []].flat().some(t => typeof t === 'object'))
    throw Error('"qa.tool" cannot declare a program: it would run outside the sandbox, so only the person can add it')
}
const filesIn = (folder: string) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => join(f.parentPath, f.name))
/** Claude can write files but not make them executable. */
function executable(folder: string) {
  for (const file of filesIn(folder)) {
    const start = Buffer.alloc(2), fd = openSync(file, 'r')
    readSync(fd, start); closeSync(fd)
    if (start.toString() === '#!') chmodSync(file, 0o755)
  }
}

export async function init(source: string, signal: AbortSignal, say: (line: string) => void): Promise<Result> {
  const git = (cwd: string, ...args: string[]) => execFileSync('/usr/bin/git', ['-C', cwd, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=DeadFlow', '-c', 'user.email=deadflow@localhost.invalid', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const maybe = (...args: string[]) => { try { return git(source, ...args) } catch { return '' } }
  const repo = maybe('rev-parse', '--show-toplevel'), head = maybe('rev-parse', '--verify', '-q', 'HEAD')
  if (!repo) throw Error(`${source} is not a Git repository`)
  if (!head) throw Error(`${repo} has no commits yet, and DeadFlow works from them`)
  const target = join(repo, '.deadflow'), existing = existsSync(target)
  const dirty = maybe('status', '--porcelain', '--', ':(top)', ':(top,exclude).deadflow') !== ''
  const parts: Parts = (await import(process.env.DEADFLOW_PARTS ?? join(import.meta.dirname, 'real.ts'))).default

  const dir = mkdtempSync(join(tmpdir(), 'deadflow-init-')), tree = join(dir, 'repo'), out = join(dir, 'out')
  const ended = new AbortController(), id = 'i' + randomBytes(3).toString('hex')
  try {
    // With no branch: the commits made to try the folder belong to nobody, and Git drops them in time.
    git(repo, 'worktree', 'add', '-q', '--detach', tree, head)
    mkdirSync(out)
    // Claude works on plain files, with no Git data it could change. Of what it leaves, only .deadflow is used.
    const work = checkout(tree, head, join(dir, 'work')), written = join(work, '.deadflow')
    if (existing) { rmSync(written, { recursive: true, force: true }); cpSync(target, written, { recursive: true }) }
    const delivery = deliveryFor(maybe('remote', 'get-url', 'origin'))
    let setup: Setup = { summary: '', missing: [], stop: '' }, problem = ''

    /** The configuration as a commit, to try it. Text is why it cannot be used: once in the project it counts as looked at, so that one never gets there. */
    const accept = async (): Promise<{ c: Context, commit: string } | string> => {
      git(tree, 'checkout', '-q', '--detach', head)
      rmSync(join(tree, '.deadflow'), { recursive: true, force: true })
      cpSync(written, join(tree, '.deadflow'), { recursive: true })
      git(tree, 'add', '-A', '-f', '--', '.deadflow')
      git(tree, 'commit', '-q', '--allow-empty', '-m', 'Configure DeadFlow')
      const commit = git(tree, 'rev-parse', 'HEAD')
      let project
      try { project = load(tree, commit); if (!existing) settled(project, delivery) }
      catch (e) { return (e as Error).message.replaceAll(tree, 'the project') }
      const c: Context = { run: { id, request: '', base: commit, parts: '', dir }, project, repo: tree, out,
        signal: AbortSignal.any([signal, ended.signal]), returned: [], earlier: '', weaker: '', note: async () => {} }
      return (existing ? undefined : await parts.refuses(c, commit)) ?? { c, commit }
    }
    const result = (more: Partial<Result>): Result => ({ repo, existing, dirty, summary: setup.summary, missing: setup.missing,
      files: filesIn(target).map(f => f.slice(repo.length + 1)).sort(), ...more })

    for (let tries = 1; ; tries++) {
      if (!existing) {
        say(tries === 1 ? 'Claude reads the project and writes .deadflow/' : `Claude corrects it (try ${tries} of ${MAX_TRIES})`)
        setup = await parts.configure(work, { flows, delivery }, problem, signal)
        signal.throwIfAborted()
        if (!existsSync(join(written, 'flow.json'))) {
          if (setup.stop) throw Error(`DeadFlow cannot work on this project as it is: ${setup.stop}`)
          problem = 'there is no .deadflow/flow.json'
          if (tries < MAX_TRIES) continue
          throw Error('Claude did not write the configuration; nothing was changed')
        }
        executable(written)
      }
      const accepted = await accept()
      signal.throwIfAborted()
      if (typeof accepted === 'string') {
        problem = accepted
        if (existing) return result({ problem })
        say('It cannot be used: ' + problem.trim().split('\n')[0].slice(0, 160))
        if (!setup.stop && tries < MAX_TRIES) continue
        throw Error(`the configuration Claude wrote cannot be used, so nothing was changed: ${setup.stop || problem}`)
      }
      if (setup.stop) problem = setup.stop
      else {
        say('Trying it: tests, and preparing what QA would use')
        let r
        try { r = await parts.tryOut(accepted.c, accepted.commit) }
        catch (e) { signal.throwIfAborted(); r = { passed: false, report: (e as Error).message, stuck: true } }
        if (r.passed) { if (!existing) deliver(); return result({ tried: r.report }) }
        problem = r.report
        say('It did not work: ' + (problem.trim().split('\n').find(l => /error|failed|cannot/i.test(l)) ?? problem.trim().split('\n')[0]).trim().slice(0, 160))
        if (!existing && !('stuck' in r) && tries < MAX_TRIES) continue
      }
      // Not proven, but it is most of the way: the person gets it with what is wrong.
      if (!existing) deliver()
      return result({ problem })
    }
    function deliver() {
      if (existsSync(target)) throw Error(`${target} appeared meanwhile, so it was left as it is`)
      cpSync(written, target, { recursive: true })
    }
  } finally {
    ended.abort()
    if (existsSync(tree)) try { removeWorktree(repositoryOf(repo), tree) } catch (e) { say(`The worktree ${tree} could not be removed: ${(e as Error).message}`) }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}
