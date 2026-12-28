// What a project says about its own flow: the .deadflow folder of the commit a run starts from.
// It is read once, from that commit, so nothing an agent edits later changes how it is judged.
import { guarded } from './git.ts'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join, posix } from 'node:path'
import { z } from 'zod'
import { missing, type Tool } from './tools.ts'

export type Check = 'tests' | 'review' | 'qa'
export type Type = 'bug' | 'feature' | 'task'
/** One tool or several; by its name, the one DeadFlow brings. */
type Tools<Name> = Name | Tool | (Name | Tool)[]
export type Project = {
  /** One sentence for the agents: what the project is. */ about: string
  /** Files with the project's conventions. */ read: string[]
  /** Checks for each type of request, in order; those in a nested list run at the same time. The person's approval always closes it. */
  flows: Record<Type, (Check | 'approval' | Check[])[]>
  tests: { kind: 'swift', folder: string } | { kind: 'compose', file: string, service: string } |
    { kind: 'script', /** Its exit code is the result. */ run: string }
  /** Whether tests and packaging in the sandbox may use the network, this Mac's own services included. */ network?: boolean
  qa: { /** File in .deadflow with what the tester has to know; loaded, its content. */ guide: string } & (
    { kind: 'mac-app', package: string, tool?: Tools<'fingertip'> } |
    { kind: 'ios-app', package: string, /** Model of the simulator, as `simctl` calls it. */ device: string, tool?: Tools<'fingertip'> } |
    { kind: 'web', file: string, /** Service that answers the browser. */ app: string, port: number, tool?: Tools<'kymo'> } |
    { /** Whatever the script leaves in a folder, for a tool of the project. */ kind: 'build', package: string, tool: Tool | Tool[] } |
    { kind: 'api', file: string, /** Service under test. */ app: string, /** Service that has Node, where the tester's scripts run. */ client: string,
      /** Services the tester may stop, to see what happens when they fail. */ can_stop: string[] })
  /** What happens once approved: a branch left in the repository, or a pull request into the branch the run started from. */
  delivery: 'merge' | { kind: 'pull-request', /** OWNER/NAME on GitHub. */ repository: string }
}

const text = z.string().trim().min(1), service = z.string().regex(/^[a-z][a-z0-9_-]*$/)
const inside = text.refine((p: string) => !p.startsWith('/') && posix.normalize(p) === p && !p.startsWith('..'), 'must be a relative path inside the folder')
const check = z.enum(['tests', 'review', 'qa'])
const flow = z.array(z.union([check, z.literal('approval'), z.array(check).min(1)])).refine((f: Project['flows']['bug']) => {
  const all = f.flat()
  return f.length > 1 && f.at(-1) === 'approval' && new Set(all).size === all.length
}, 'needs at least one check, none twice, and "approval" at the end')
const names = z.array(z.string().regex(/^[\w-]+$/)).min(1)
const own = z.strictObject({ name: service, command: z.string().startsWith('/', 'must be an absolute path'), args: z.array(z.string()), tools: names.optional(), acts: names.optional(), instructions: inside })
  .refine((t: Tool) => !t.tools || !t.acts || t.acts.every(a => t.tools!.includes(a)), '"acts" must be some of "tools"')
type Named = Tool | string
const name = (tool: Named) => typeof tool === 'string' ? tool : tool.name
const several = <T extends z.ZodType<Named>>(one: T) => z.union([one, z.array(one).min(1).refine(all => new Set(all.map(name)).size === all.length, 'has two tools with the same name')])
const fingertip = several(z.union([z.literal('fingertip'), own])).optional()
const schema = z.strictObject({
  about: text, read: z.array(inside), flows: z.strictObject({ bug: flow, feature: flow, task: flow }),
  tests: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('swift'), folder: inside }),
    z.strictObject({ kind: z.literal('compose'), file: inside, service }), z.strictObject({ kind: z.literal('script'), run: inside })]),
  network: z.boolean().optional(),
  qa: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('mac-app'), guide: inside, package: inside, tool: fingertip }),
    z.strictObject({ kind: z.literal('ios-app'), guide: inside, package: inside, device: text, tool: fingertip }),
    z.strictObject({ kind: z.literal('web'), guide: inside, file: inside, app: service, port: z.int().min(1).max(65535), tool: several(z.union([z.literal('kymo'), own])).optional() }),
    z.strictObject({ kind: z.literal('build'), guide: inside, package: inside, tool: several(own) }),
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
  const qa = { ...project.qa, guide: show(project.qa.guide) }
  if ('tool' in qa && qa.tool) {
    const { kind } = qa, read = (tool: Named): Named => {
      if (typeof tool === 'string') return tool
      const loaded = { ...tool, instructions: show(tool.instructions) }, absent = missing(kind, loaded)
      if (absent) throw Error(`.deadflow/flow.json: the tool ${tool.name} names {${absent}}, which QA of the kind ${kind} does not have`)
      return loaded
    }
    Object.assign(qa, { tool: Array.isArray(qa.tool) ? qa.tool.map(read) : read(qa.tool) })
  }
  return { ...project, qa }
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
    { env: { ...guarded(repo, { PATH: '/usr/bin:/bin' }), GIT_INDEX_FILE: join(root, 'index') } })
  return tree
}
