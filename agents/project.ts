// What a project says about its own flow: the .deadflow folder of the commit a run starts from.
// It is read once, from that commit, so nothing an agent edits later changes how it is judged.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join, posix } from 'node:path'
import { z } from 'zod'

export type Check = 'tests' | 'review' | 'qa'
export type Type = 'bug' | 'feature' | 'task'
export type Project = {
  /** One sentence for the agents: what the project is. */ about: string
  /** Files with the project's conventions. */ read: string[]
  /** Checks for each type of request, in order; those in a nested list run at the same time. The person's approval always closes it. */
  flows: Record<Type, (Check | 'approval' | Check[])[]>
  tests: { kind: 'swift', folder: string } | { kind: 'compose', file: string, service: string }
  qa: { /** File in .deadflow with what the tester has to know; loaded, its content. */ guide: string } & (
    { kind: 'mac-app', package: string } |
    { kind: 'api', file: string, /** Service under test. */ app: string, /** Service that has Node, where the tester's scripts run. */ client: string,
      /** Services the tester may stop, to see what happens when they fail. */ can_stop: string[] })
  /** What happens once approved: a merge in the run's own clone, or a pull request into the branch the run started from. */
  delivery: 'merge' | { kind: 'pull-request', /** OWNER/NAME on GitHub. */ repository: string }
}

const text = z.string().trim().min(1), service = z.string().regex(/^[a-z][a-z0-9_-]*$/)
const inside = text.refine((p: string) => !p.startsWith('/') && posix.normalize(p) === p && !p.startsWith('..'), 'must be a relative path inside the folder')
const check = z.enum(['tests', 'review', 'qa'])
const flow = z.array(z.union([check, z.literal('approval'), z.array(check).min(1)])).refine((f: Project['flows']['bug']) => {
  const all = f.flat()
  return f.length > 1 && f.at(-1) === 'approval' && new Set(all).size === all.length
}, 'needs at least one check, none twice, and "approval" at the end')
const schema = z.strictObject({
  about: text, read: z.array(inside), flows: z.strictObject({ bug: flow, feature: flow, task: flow }),
  tests: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('swift'), folder: inside }),
    z.strictObject({ kind: z.literal('compose'), file: inside, service })]),
  qa: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('mac-app'), guide: inside, package: inside }),
    z.strictObject({ kind: z.literal('api'), guide: inside, file: inside, app: service, client: service, can_stop: z.array(service) })]),
  delivery: z.union([z.literal('merge'), z.strictObject({ kind: z.literal('pull-request'),
    repository: z.string().regex(/^[A-Za-z0-9][\w-]*\/[\w.-]+$/, 'must be OWNER/NAME on GitHub') })])
})

export function load(repo: string, commit = 'HEAD'): Project {
  const show = (file: string) => {
    try { return execFileSync('/usr/bin/git', ['-C', repo, 'show', `${commit}:.deadflow/${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
    catch { throw Error(`${repo} does not say how it is worked on: there is no .deadflow/${file} in ${commit}`) }
  }
  let raw
  try { raw = JSON.parse(show('flow.json')) } catch (e) { throw e instanceof SyntaxError ? Error(`.deadflow/flow.json is not valid JSON: ${e.message}`) : e }
  const result = schema.safeParse(raw)
  if (!result.success) throw Error('.deadflow/flow.json: ' + z.prettifyError(result.error))
  const project: Project = result.data
  for (const part of [project.tests, project.qa]) if ('file' in part) show(part.file)
  return { ...project, qa: { ...project.qa, guide: show(project.qa.guide) } }
}
/** Runs from before projects declared their flow were all of Interlinked. This is the one it had. */
export const legacy = (): Project => ({
  about: 'Interlinked, a macOS app in Swift. Its sources are in mac/.', read: ['AGENTS.md'],
  flows: { bug: ['tests', ['review', 'qa'], 'approval'], feature: ['tests', ['review', 'qa'], 'approval'], task: ['tests', 'review', 'approval'] },
  tests: { kind: 'swift', folder: 'mac' },
  qa: { kind: 'mac-app', package: 'mac/interlinked', guide: 'The app is a disposable copy with its own empty data: create through the interface whatever you need (projects, tasks). It is in Spanish and runs a local simulation, with no real accounts or models.\n' },
  delivery: 'merge'
})

/** The files of a commit in a folder with no Git data. Unchanged files keep their dates, so builds stay incremental. */
export function checkout(repo: string, commit: string, root: string) {
  const tree = join(root, 'checkout')
  mkdirSync(tree, { recursive: true })
  for (const made of ['home', 'tmp', 'salida']) rmSync(join(root, made), { recursive: true, force: true })
  execFileSync('/usr/bin/git', ['--git-dir=' + join(repo, '.git'), '--work-tree=' + tree, 'read-tree', '--reset', '-u', commit],
    { env: { PATH: '/usr/bin:/bin', GIT_INDEX_FILE: join(root, 'index') } })
  return tree
}
