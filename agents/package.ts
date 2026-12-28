// Turns one version of a macOS project into an app of its own, with its own data.
import { accessSync, constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, join, sep } from 'node:path'
import { requireThat, type Exec } from './exec.ts'
import { denial, isolation } from './swift.ts'

const problem = 'the app left by the script cannot be opened: check its contents'

// The bundle comes from project code. Nothing in it may point outside.
function checkBundle(app: string) {
  const root = realpathSync(app)
  requireThat(lstatSync(app).isDirectory(), problem)
  for (const entry of readdirSync(app, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name)
    if (entry.isSymbolicLink()) {
      requireThat(existsSync(path) && realpathSync(path).startsWith(root + sep), problem)
    } else requireThat(entry.isFile() || entry.isDirectory(), problem)
  }
}

// macOS still accepts the signature of a program that lost its permission to run.
function canRun(app: string, program: string) {
  const path = join(app, 'Contents', 'MacOS', program)
  if (!/^[^/\0]+$/.test(program) || program.startsWith('.')) return false
  // A damaged folder on the way is the same as a missing program.
  try { accessSync(path, constants.X_OK); return lstatSync(path).isFile() } catch { return false }
}

// plutil ends its answer with a line break. Any other space belongs to the value.
const line = (output: string) => output.replace(/\n$/, '')

// The program carries the signature of every architecture, and each one seals the rest of the app.
// Signing a changed app again changes these files.
function fingerprint(app: string, program: string) {
  const signature = join(app, 'Contents', '_CodeSignature')
  const files = [join(app, 'Contents', 'MacOS', program), ...readdirSync(signature).sort().map(name => join(signature, name))]
  const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
  return digest(files.map(file => digest(readFileSync(file))).join('\n'))
}

/** Kept next to the app: which one was packaged and what it was. */
type Seal = { app: string, hash: string }

function savedSeal(target: string): Seal | undefined {
  try {
    const { app, hash } = JSON.parse(readFileSync(join(target, 'sello.json'), 'utf8'))
    if (typeof hash === 'string' && typeof app === 'string' && app.endsWith('.app') && basename(app) === app) return { app, hash }
  } catch { /* Without a readable seal there is nothing to trust. */ }
}

/** The identity of the app of one version, which no other app has. */
export const bundleId = (id: string, version: string) => `dev.deadflow.${id.slice(0, 8)}.${version.slice(0, 8)}.qa`
export type Packaged = { app?: string, rejected?: string, output?: string }
/** Runs the project's own script with `empaquetar <folder>`, isolated like its tests.
 * The identity is written afterwards, so the project cannot choose which data the app opens. */
export async function packageApp(exec: Exec, checkout: string, script: string, target: string, id: string, version: string): Promise<Packaged> {
  const short = version.slice(0, 8)
  const identifier = bundleId(id, version)
  // A damaged app, or another one left in its place, is not this version.
  const intact = async (app: string, hash: string) => {
    const plist = join(app, 'Contents', 'Info.plist')
    for (const [key, value] of [['DeadFlowVersion', version], ['CFBundleIdentifier', identifier]]) {
      const read = await exec(target, '/usr/bin/plutil', ['-extract',key,'raw','-o','-',plist])
      if (!read.ok || read.output.trim() !== value) return false
    }
    const program = await exec(target, '/usr/bin/plutil', ['-extract','CFBundleExecutable','raw','-o','-',plist])
    if (!program.ok || !canRun(app, line(program.output))) return false
    if (!(await exec(target, '/usr/bin/codesign', ['--verify','--deep','--strict',app])).ok) return false
    try { return fingerprint(app, line(program.output)) === hash } catch { return false }
  }
  const saved = savedSeal(target)
  if (saved && await intact(join(target, saved.app), saved.hash)) return { app: join(target, saved.app) }
  const out = join(realpathSync(dirname(checkout)), 'salida')
  mkdirSync(out, { mode: 0o700 })
  const isolated = await isolation(exec, checkout)
  const result = await isolated.run(checkout, [join(checkout, script), 'empaquetar', out]).finally(isolated.clean)
  const output = [result.output, result.error].filter(Boolean).join('\n').trim().slice(-5200)
  if (!result.ok) {
    // Xcode's tools report the cache they could not save and carry on. That is never the reason.
    const relevant = output.split('\n').filter(line => !/^\w+: error: couldn't create cache file /.test(line)).join('\n')
    return { rejected: denial(relevant)?.replace('The tests tried', 'The script tried') ??
      'The script could not package the app', output }
  }
  // The script can write next to this folder, so it could have left a link in its place.
  requireThat(lstatSync(out, { throwIfNoEntry: false })?.isDirectory() && realpathSync(out) === out, problem)
  const apps = readdirSync(out).filter(name => name.endsWith('.app'))
  if (apps.length !== 1) return { rejected: 'The script has to leave exactly one app in the given folder', output }
  const built = join(out, apps[0])
  checkBundle(built)

  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  const preparing = mkdtempSync(join(dirname(target), 'preparando-'))
  try {
    const name = apps[0].slice(0, -4) + ' ' + short
    const app = join(preparing, name + '.app'), plist = join(app, 'Contents', 'Info.plist')
    cpSync(built, app, { recursive: true, verbatimSymlinks: true })
    const run = async (executable: string, args: string[]) => {
      const done = await exec(preparing, executable, args)
      requireThat(done.ok, problem)
      return line(done.output)
    }
    requireThat(existsSync(plist) && lstatSync(plist).isFile(), problem)
    const program = await run('/usr/bin/plutil', ['-extract','CFBundleExecutable','raw','-o','-',plist])
    requireThat(canRun(app, program), 'the program of the app is missing or has no permission to run: check the script')
    // Its own home keeps files away from the ones of the installed app.
    const home = join(target, 'datos')
    const identity: [string, string, string][] = [
      ['CFBundleIdentifier','-string',identifier],
      ['CFBundleName','-string',name], ['CFBundleDisplayName','-string',name], ['DeadFlowVersion','-string',version],
      ['LSEnvironment','-json',JSON.stringify({ CFFIXED_USER_HOME: home, HOME: home })]
    ]
    for (const [key, kind, value] of identity) await run('/usr/bin/plutil', ['-replace',key,kind,value,plist])
    mkdirSync(join(preparing, 'datos'), { mode: 0o700 })
    await run('/usr/bin/codesign', ['--force','--deep','--sign','-',app])
    await run('/usr/bin/codesign', ['--verify','--strict',app])
    const sealed: Seal = { app: name + '.app', hash: fingerprint(app, program) }
    writeFileSync(join(preparing, 'sello.json'), JSON.stringify(sealed), { mode: 0o600 })
    // If only the app is missing or damaged, its data stays and the app returns next to it.
    if (existsSync(target)) {
      rmSync(join(target, name + '.app'), { recursive: true, force: true })
      renameSync(app, join(target, name + '.app'))
      renameSync(join(preparing, 'sello.json'), join(target, 'sello.json'))
    } else renameSync(preparing, target)
    return { app: join(target, name + '.app') }
  } finally { rmSync(preparing, { recursive: true, force: true }) }
}
