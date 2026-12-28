// A private copy of the Kymo browser. The installed one shares its window, profiles and saved sessions with
// every agent of the person; this one has its own identity and an empty home, and is deleted after use.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { requireThat, type Exec } from './exec.ts'

const installed = '/Applications/Kymo.app'
export async function withKymo<T>(exec: Exec, id: string, use: (home: string) => Promise<T>) {
  requireThat(existsSync(installed), 'QA of a website needs Kymo in /Applications')
  // Short on purpose: Kymo opens a local socket inside, and macOS limits the length of its path.
  const home = mkdtempSync('/tmp/deadflow-kymo-'), app = join(home, 'Kymo.app'), plist = join(app, 'Contents/Info.plist')
  // Opened by macOS and not by us, so it does not end with this process. Only this copy has that folder in its path.
  const remove = () => {
    spawnSync('/usr/bin/pkill', ['-f', basename(home) + '/Kymo.app/'])
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  process.once('exit', remove)
  try {
    const run = async (program: string, ...args: string[]) => requireThat((await exec(home, program, args)).ok, 'could not prepare a copy of Kymo')
    await run('/bin/cp', '-Rc', installed, app)
    await run('/usr/bin/plutil', '-replace', 'CFBundleIdentifier', '-string', `dev.deadflow.${id.slice(0, 8)}.kymo`, plist)
    await run('/usr/bin/plutil', '-replace', 'LSEnvironment', '-json', JSON.stringify({ HOME: home, CFFIXED_USER_HOME: home }), plist)
    // Without its address there is nowhere to send crash reports. It may already be missing.
    await exec(home, '/usr/bin/plutil', ['-remove', 'SentryDSN', plist])
    await run('/usr/bin/codesign', '--force', '--deep', '--sign', '-', app)
    return await use(home)
  } finally {
    process.off('exit', remove)
    remove()
  }
}
