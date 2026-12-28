// Takes an approved version to GitHub as a pull request, with the person's own git and gh.
// It works from a repository made here: agents write where the run works, so its Git configuration is not trusted with a push.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** `branch` is where the run started and where its pull request goes. */
export type Target = { repository: string, branch: string }

function open(dir: string, { repository, branch }: Target) {
  const bare = join(dir, 'delivery.git'), url = `https://github.com/${repository}.git`
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  const run = (program: string, args: string[], more: { env?: Record<string, string>, input?: string } = {}) =>
    execFileSync(program, args, { cwd: dir, encoding: 'utf8', timeout: 120_000, input: more.input, env: { ...env, ...more.env }, stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  const git = (args: string[], more = {}) => run('/usr/bin/git', ['--git-dir', bare, '-c', 'core.hooksPath=/dev/null',
    '-c', 'credential.https://github.com.helper=', '-c', 'credential.https://github.com.helper=!gh auth git-credential', ...args], more)
  if (!existsSync(bare)) run('/usr/bin/git', ['init', '-q', '--bare', bare])
  git(['fetch', '-q', '--no-tags', url, `+refs/heads/${branch}:refs/github/base`])
  git(['fetch', '-q', '--no-tags', join(dir, 'repo'), '+HEAD:refs/run/head'])
  return { git, url, gh: (...args: string[]) => run('gh', args) }
}

/** The commit on GitHub the run's work sits on. Only .deadflow may differ from what the run started with. */
function upstream(git: ReturnType<typeof open>['git'], base: string, { repository, branch }: Target) {
  let from = ''
  try {
    from = git(['merge-base', base, 'refs/github/base'])
    git(['diff', '--quiet', from, base, '--', ':(top)', ':(top,exclude).deadflow'])
  } catch { throw Error(`the run starts from commits that are not in ${branch} of ${repository}; push them first, or its pull request would carry them`) }
  return from
}

/** Fails now, before any model works, if the result could not be delivered later. */
export function deliverable(dir: string, base: string, target: Target) { upstream(open(dir, target).git, base, target) }

/** Opens the pull request, or finds the one an interrupted attempt opened. Returns its address. */
export function pullRequest(dir: string, id: string, base: string, commit: string, target: Target, title: string, body: string) {
  const { git, gh, url } = open(dir, target), from = upstream(git, base, target), branch = `deadflow/${id}`
  // The approved files exactly, except .deadflow, which stays as GitHub has it.
  const entries = (of: string, own: boolean) => git(['ls-tree', '-z', of]).split('\0').filter(l => l && (l.split('\t')[1] === '.deadflow') === own)
  const tree = git(['mktree', '-z'], { input: [...entries(commit, false), ...entries(from, true)].map(l => l + '\0').join('') })
  // Dated like the approved commit, so repeating this makes the same one.
  const date = git(['show', '-s', '--format=%aI', commit])
  const made = git(['commit-tree', tree, '-p', from, '-F', '-'], { input: `${title}\n\n${body}\n`, env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })
  git(['push', '-q', url, `${made}:refs/heads/${branch}`])
  const existing = JSON.parse(gh('pr', 'list', '-R', target.repository, '--head', branch, '--state', 'all', '--json', 'url')) as { url: string }[]
  return existing[0]?.url ?? gh('pr', 'create', '-R', target.repository, '--base', target.branch, '--head', branch, '--title', title, '--body', body).split('\n').at(-1)!
}
