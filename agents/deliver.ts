// Takes an approved version to GitHub as a pull request, with the person's own git and gh.
// It works from a repository made here: agents write where the run works, so its Git configuration is not trusted with a push.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** `branch` is where the run started and where its pull request goes. */
export type Target = { repository: string, branch: string }

function open(dir: string, { repository }: Target) {
  const bare = join(dir, 'delivery.git'), url = `https://github.com/${repository}.git`
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  const run = (program: string, args: string[], more: { env?: Record<string, string>, input?: string } = {}) =>
    execFileSync(program, args, { cwd: dir, encoding: 'utf8', timeout: 120_000, input: more.input, env: { ...env, ...more.env }, stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  // Everything is synced: the log will name a commit that has to be here after a power cut.
  const git = (args: string[], more = {}) => run('/usr/bin/git', ['--git-dir', bare, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsync=all',
    '-c', 'credential.https://github.com.helper=', '-c', 'credential.https://github.com.helper=!gh auth git-credential', ...args], more)
  if (!existsSync(bare)) run('/usr/bin/git', ['init', '-q', '--bare', bare])
  return { git, url, gh: (...args: string[]) => run('gh', args) }
}

/** The commit on GitHub the run's work sits on. Only .deadflow may differ from what the run started with. */
function upstream({ git, url }: Pick<ReturnType<typeof open>, 'git' | 'url'>, dir: string, base: string, { repository, branch }: Target) {
  git(['fetch', '-q', '--no-tags', url, `+refs/heads/${branch}:refs/github/base`])
  git(['fetch', '-q', '--no-tags', join(dir, 'repo'), '+HEAD:refs/run/head'])
  let from = ''
  try {
    from = git(['merge-base', base, 'refs/github/base'])
    git(['diff', '--quiet', from, base, '--', ':(top)', ':(top,exclude).deadflow'])
  } catch { throw Error(`the run starts from commits that are not in ${branch} of ${repository}; push them first, or its pull request would carry them`) }
  return from
}

/** Fails now, before any model works, if the result could not be delivered later. */
export function deliverable(dir: string, base: string, target: Target) { upstream(open(dir, target), dir, base, target) }

type Found = { url: string, state: string, isCrossRepository: boolean, headRefName: string, baseRefName: string, headRefOid: string }
/** What GitHub has of a run. Not being able to ask is an error, never an absence. */
function published(dir: string, id: string, target: Target) {
  const opened = open(dir, target), branch = `deadflow/${id}`, ref = `refs/heads/${branch}`
  return { ...opened, branch, ref,
    /** The commit its branch is at, if it exists. */
    tip: () => opened.git(['ls-remote', opened.url, ref]).split('\n').find(l => l.endsWith(`\t${ref}`))?.split('\t')[0],
    pulls: (): Found[] => JSON.parse(opened.gh('pr', 'list', '-R', target.repository, '--head', branch, '--state', 'all',
      '--json', 'url,state,isCrossRepository,headRefName,baseRefName,headRefOid')) }
}

/** Makes the commit to deliver, without publishing it, and returns its SHA. The log has to hold it before `pullRequest` is called.
 * Whatever GitHub already has of this run was published without that record, and nothing found there or here can stand in for it. */
export function prepare(dir: string, id: string, base: string, commit: string, target: Target, title: string, body: string) {
  const github = published(dir, id, target), { git, branch } = github, tip = github.tip()
  const signs = [...(tip ? [`the branch ${branch} at ${tip}`] : []), ...github.pulls().map(p => `the pull request ${p.url}`)]
  if (signs.length) throw Error(`${target.repository} already has ${signs.join(' and ')}, but this run has no record of the commit it prepared, ` +
    'so it cannot tell whether that is its delivery. Nothing was changed on GitHub; look at it there')
  const from = upstream(github, dir, base, target)
  // The approved files exactly, except .deadflow, which stays as GitHub has it.
  const entries = (of: string, own: boolean) => git(['ls-tree', '-z', of]).split('\0').filter(l => l && (l.split('\t')[1] === '.deadflow') === own)
  const tree = git(['mktree', '-z'], { input: [...entries(commit, false), ...entries(from, true)].map(l => l + '\0').join('') })
  // Dated like the approved commit.
  const date = git(['show', '-s', '--format=%aI', commit])
  const made = git(['commit-tree', tree, '-p', from, '-F', '-'], { input: `${title}\n\n${body}\n`, env: { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })
  // Git drops in time what no ref holds.
  git(['update-ref', 'refs/run/prepared', made])
  return made
}

/** Opens the pull request with the commit the log holds, or finds the one an interrupted attempt opened. Returns its address. */
export function pullRequest(dir: string, id: string, prepared: string, target: Target, title: string, body: string) {
  const { git, gh, url, branch, ref, tip, pulls } = published(dir, id, target)
  const verified = () => {
    const found = pulls().map(p => ({ url: p.url, wrong: [
      p.state !== 'OPEN' && `it is ${p.state.toLowerCase()}, not open`,
      // It was asked of the target repository, so one that is not from a fork has both branches there, also if the repository was renamed.
      p.isCrossRepository !== false && `its branch is in another repository, not in ${target.repository}`,
      p.headRefName !== branch && `it comes from ${p.headRefName}, not from ${branch}`,
      p.baseRefName !== target.branch && `it goes into ${p.baseRefName}, not into ${target.branch}`,
      p.headRefOid !== prepared && `it is at ${p.headRefOid}, not at ${prepared}`
    ].filter(Boolean).join('; ') }))
    const right = found.find(p => !p.wrong)
    if (found.length && !right) throw Error(`the pull request on GitHub is not the one this run prepared: ${found.map(p => `${p.url}: ${p.wrong}`).join('. ')}. ` +
      'DeadFlow does not change it; correct it there and resume')
    return right?.url
  }
  const existing = verified()
  if (existing) return existing
  const at = tip()
  if (at && at !== prepared) throw Error(`the branch ${branch} of ${target.repository} is at ${at}, and this run prepared ${prepared}. DeadFlow does not move it; correct it there and resume`)
  if (!at) {
    try { git(['cat-file', '-e', `${prepared}^{commit}`]) }
    catch { throw Error(`the commit this run prepared, ${prepared}, is no longer in ${join(dir, 'delivery.git')}, and another one is not made in its place; put it back and resume`) }
    // Only if the branch still does not exist.
    git(['push', '-q', `--force-with-lease=${ref}:`, url, `${prepared}:${ref}`])
  }
  gh('pr', 'create', '-R', target.repository, '--base', target.branch, '--head', branch, '--title', title, '--body', body)
  const made = verified()
  if (!made) throw Error('GitHub does not show yet the pull request it just opened; resume to look again')
  return made
}
