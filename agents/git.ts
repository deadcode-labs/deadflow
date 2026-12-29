// A worktree shares the configuration of the person's repository, which can name programs to run. One with a relative
// path would be looked for among the files an agent writes, so none of them runs in what DeadFlow does there.
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

/**
 * `env` with more configuration for Git, which wins over any other. It goes where Git leaves its own -c for the programs it starts,
 * and at the end: DeadFlow can be one of them, and what is there wins over GIT_CONFIG_COUNT.
 */
function adding(env: NodeJS.ProcessEnv, pairs: string[][]): NodeJS.ProcessEnv {
  const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
  return { ...env, GIT_CONFIG_PARAMETERS: [...(env.GIT_CONFIG_PARAMETERS ? [env.GIT_CONFIG_PARAMETERS] : []),
    ...pairs.map(([key, value]) => `${quoted(key)}=${quoted(value)}`)].join(' ') }
}

/** `env` with the hooks, the monitor and the filters of the repository off. Those of the person's own account stay as they are. */
export function guarded(cwd: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  // With it, `git config` would list another file and not what the repository configures.
  env = { ...env, GIT_CONFIG: undefined }
  const all = execFileSync('/usr/bin/git', ['config', '--list', '--show-scope', '-z'], { cwd, env, encoding: 'utf8', maxBuffer: 20_000_000 }).split('\0')
  const own = new Map<string, string>(), theirs = new Set<string>(), hooks = new Set<string>()
  for (let i = 0; i + 1 < all.length; i += 2) {
    const [key, ...value] = all[i + 1].split('\n')
    // Newer versions of Git also take hooks from the configuration, whatever core.hooksPath says.
    const hook = /^(hook\..*)\.[^.]+$/s.exec(key)
    if (hook && /^(local|worktree)$/.test(all[i])) hooks.add(hook[1] + '.enabled')
    if (!/^filter\..*\.(clean|smudge|process|required)$/s.test(key)) continue
    if (/^(local|worktree)$/.test(all[i])) theirs.add(key)
    else own.set(key, value.join('\n'))
  }
  return adding(env, [['core.hooksPath', '/dev/null'], ['core.fsmonitor', 'false'], ...[...hooks].map(key => [key, 'false']),
    ...[...theirs].map(key => [key, own.get(key) ?? (key.endsWith('.required') ? 'false' : '')])])
}

/** What Git answers in a folder of the person. Only the end of line it adds is taken off, because the name of a folder can end in a space. */
export function git(at: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  // If there is no such folder, Git is the one to say it.
  return execFileSync('/usr/bin/git', ['-C', at, ...args], { env: existsSync(at + '/') ? guarded(at, env) : env,
    encoding: 'utf8', maxBuffer: Infinity, stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\n$/, '')
}

/**
 * Whether `git status` would show something. Git would enter each submodule with the programs that only the submodule configures,
 * so here it just compares their commits, and each one is asked apart, with its own turned off. What the person chose to ignore
 * in a submodule is still ignored. `tracked` leaves out untracked files, like -uno.
 */
export function uncommitted(folder: string, env: NodeJS.ProcessEnv = process.env, tracked = false): boolean {
  const status = (env: NodeJS.ProcessEnv) => git(folder, ['status', '--porcelain', ...(tracked ? ['-uno'] : [])], env) !== ''
  const index = git(folder, ['--no-literal-pathspecs', 'ls-files', '-s', '-v', '-z', '--full-name', ':/'], env).split('\0')
  // A conflict, M, is a change. It can be in .gitmodules, which could not be read then. H leaves out what the person told Git not to look at.
  if (index.some(f => f.startsWith('M '))) return true
  const inner = index.filter(f => f.startsWith('H 160000 ')).map(f => f.slice(f.indexOf('\t') + 1))
  if (!inner.length) return status(env)

  const config = (...from: string[]) => git(folder, ['config', ...from, '--list', '-z'], env).split('\0').filter(Boolean)
    .map((line): [string, string] => { const at = line.indexOf('\n'); return at < 0 ? [line, 'true'] : [line.slice(0, at), line.slice(at + 1)] })
  const top = git(folder, ['rev-parse', '--show-toplevel'], env), file = join(top, '.gitmodules')
  const declared = existsSync(file) ? config('--file', file) : index.some(f => /^\S \d+ \S+ 0\t\.gitmodules$/.test(f)) ? config('--blob', ':.gitmodules') : []
  const own = new Map(config()), names = new Map<string, string>(), rules = new Map<string, string>()
  for (const [key, value] of declared) {
    const [, name, what] = /^submodule\.(.*)\.(path|ignore)$/s.exec(key) ?? []
    if (what === 'path') names.set(value, name)
    else if (what && /^(all|dirty|untracked|none)$/.test(value)) rules.set(name, value)
  }
  // The order of Git: the submodule in the configuration, then in .gitmodules, and then what is said for all of them.
  const quiet = tracked || /^(no|false|off|0|)$/i.test(own.get('status.showuntrackedfiles') ?? 'normal'), usual = own.get('diff.ignoresubmodules') ?? 'none'
  const rest = quiet && usual === 'none' ? 'untracked' : usual
  const rule = (path: string) => { const name = names.get(path); return name === undefined ? rest : own.get(`submodule.${name}.ignore`) ?? rules.get(name) ?? rest }
  // With "dirty" Git does not enter it, and still sees another commit.
  const outside = (rule: string) => rule === 'all' ? 'all' : 'dirty'
  if (status(adding(env, [['diff.ignoreSubmodules', outside(rest)],
    ...inner.filter(path => names.has(path)).map(path => [`submodule.${names.get(path)}.ignore`, outside(rule(path))])]))) return true

  // What points at the repository around it is not for the submodule. Like Git, only the configuration given for this command goes on.
  const around = git(folder, ['rev-parse', '--local-env-vars'], env).split('\n').filter(name => !/^GIT_CONFIG_(PARAMETERS|COUNT)$/.test(name))
  const apart = Object.fromEntries(Object.entries(env).filter(([name]) => !around.includes(name)))
  return inner.some(path => {
    const at = join(top, path), ignored = rule(path)
    // Without a repository of its own there, Git would answer for the one around it.
    return ignored !== 'all' && ignored !== 'dirty' && existsSync(join(at, '.git')) && git(at, ['rev-parse', '--show-cdup'], apart) === ''
      && uncommitted(at, apart, ignored === 'untracked')
  })
}

/**
 * Agents write where a run works, a clone in old ones, so nothing in it is trusted: not its configuration, which can name programs to run,
 * nor what it says a commit holds. The two versions are copied to a repository of our own, where Git works out
 * the name of everything it receives, and compared there. `show` gets that repository, which is removed when it ends, and the environment for Git.
 */
export async function compare<T>(repository: string, base: string, commit: string, show: (own: string, env: Record<string, string>) => Promise<T>): Promise<T> {
  const own = mkdtempSync(join(tmpdir(), 'deadflow-diff-'))
  const env = { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0' }
  const git = (...args: string[]) => promisify(execFile)('/usr/bin/git', ['--git-dir', own, ...args], { maxBuffer: 20_000_000, env })
  try {
    // Git does not copy between repositories that name things differently.
    await git('init', '-q', '--bare', `--object-format=${base.length === 64 ? 'sha256' : 'sha1'}`)
    await git('fetch', '-q', '--no-tags', '--no-auto-maintenance', '--depth=1', repository, base, commit)
    return await show(own, env)
  } finally { rmSync(own, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
}
