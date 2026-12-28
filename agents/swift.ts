// The tests and scripts of a macOS project, isolated from this Mac.
import { basename, dirname, join } from 'node:path'
import { mkdirSync, realpathSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { requireThat, type Exec } from './exec.ts'

export type Cause = 'code' | 'missing' | 'denied' | 'interrupted'

const developer = '/Applications/Xcode.app/Contents/Developer'
const bin = developer + '/Toolchains/XcodeDefault.xctoolchain/usr/bin/'
const frameworks = developer+'/Platforms/MacOSX.platform/Developer/Library/Frameworks'
// The Swift side of XCTest lives apart from its framework.
const support = developer+'/Platforms/MacOSX.platform/Developer/usr/lib'

// Project code is arbitrary. It runs on one exported commit without its Git metadata,
// with an empty home and no network. A missing sandbox must fail closed.
export async function isolation(exec: Exec, checkout: string) {
  const root = realpathSync(dirname(checkout))
  const home = join(root, 'home'), tmp = join(root, 'tmp')
  for (const dir of [home,tmp]) mkdirSync(dir, { mode: 0o700 })
  const node = realpathSync(process.execPath)
  const profile = [
    '(version 1)', '(deny default)', '(allow signal (target same-sandbox))',
    '(allow process-exec process-fork sysctl-read mach-lookup ipc-posix-shm file-read-metadata file-map-executable)',
    '(allow file-read* (literal "/") (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/sbin")',
    ' (subpath "/Library/Developer") (subpath "/Library/Apple/System") (subpath "/Applications/Xcode.app") (subpath "/opt/homebrew/Cellar")',
    ' (subpath "/opt/homebrew/opt") (subpath "/private/etc") (subpath "/private/var/db/timezone")',
    ' (subpath "/dev") (subpath ' + JSON.stringify(root) + ') (literal ' + JSON.stringify(node) + '))',
    // A Node started by the tests reads this public file and exits if it cannot.
    '(allow file-read* (literal "/opt/homebrew/etc/openssl@3/openssl.cnf"))',
    '(allow file-write* (subpath ' + JSON.stringify(root) + ') (literal "/dev/null"))'
  ]
  // Foundation writes atomic replacements in the system temporary folder even
  // when TMPDIR points at the disposable checkout. This run gets its own
  // subfolder there, so it cannot reach the files of any other program.
  const result = await exec(checkout, '/usr/bin/getconf',['DARWIN_USER_TEMP_DIR'])
  const temporary = realpathSync(result.output.trim())
  requireThat(result.ok && /^\/private\/var\/folders\/[a-z0-9_-]+\/[a-z0-9_-]+\/T$/i.test(temporary),
    'could not isolate the temporary folder of Swift')
  const own = join(temporary, 'dev.deadflow.tests.' + randomUUID())
  mkdirSync(own, { mode: 0o700 })
  // Without the accepted Xcode license, swift test silently skips XCTest.
  profile.push('(allow system-info)', '(allow file-read* (literal "/Library/Preferences/com.apple.dt.Xcode.plist"))',
    // Read only: where Xcode keeps the tool paths it already looked up. Each lookup takes seconds without it.
    '(allow file-read* (literal ' + JSON.stringify(join(temporary, 'xcrun_db')) + '))',
    '(allow file-read* file-write* (subpath ' + JSON.stringify(own) + '))')
  return {
    run: (cwd: string, command: string[]) => exec(cwd, '/usr/bin/sandbox-exec', ['-p',profile.join('\n'),...command], '', {
      OPENSSL_CONF: '/dev/null', DEVELOPER_DIR: developer, SWIFT_EXEC: bin+'swiftc',
      SDKROOT: developer+'/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk',
      // zsh keeps here-documents under its own prefix and ignores TMPDIR for them.
      HOME: home, TMPDIR: tmp+'/', TMPPREFIX: join(tmp,'zsh'), CFFIXED_USER_HOME: home, CLANG_MODULE_CACHE_PATH: join(home,'modules'),
      XDG_CACHE_HOME: join(home,'cache'), SWIFTPM_MODULECACHE_OVERRIDE: join(home,'modules'),
      DIRHELPER_USER_DIR_SUFFIX: basename(own)
    }),
    clean: () => rmSync(own, { recursive: true, force: true })
  }
}

export type Suite = { passed: boolean, output: string, count: number, cause?: Cause, reason?: string }
export async function checkSuite(exec: Exec, checkout: string, directory = ''): Promise<Suite> {
  const isolated = await isolation(exec, checkout)
  const home = join(realpathSync(dirname(checkout)), 'home')
  // Explicit, so a missing XCTest stops the run instead of quietly leaving its tests out.
  const command = [bin+'swift-test','--build-system','native','--disable-sandbox','--enable-xctest','--enable-swift-testing','-Xswiftc','-F'+frameworks, '-Xlinker','-rpath', '-Xlinker',frameworks,
    '-Xswiftc','-I'+support,'-Xlinker','-L'+support,'-Xlinker','-rpath','-Xlinker',support,'--cache-path',join(home,'cache'),'--config-path',join(home,'config'),
    '--security-path',join(home,'security')]
  const result = await isolated.run(join(checkout, directory), command).finally(isolated.clean)
  const logs = [result.output,result.error].filter(Boolean).join('\n').trim()
  const found = (pattern: RegExp) => Number(Array.from(logs.matchAll(pattern)).at(-1)?.[1] ?? 0)
  // Both Swift frameworks include the skipped tests in their totals.
  const skipped = Array.from(logs.matchAll(/^\S+ +Test .+ skipped(?:\.|:)/gm)).length +
    found(/Executed \d+ tests?,(?: with (\d+) tests? skipped)?/gi)
  const count = found(/Executed (\d+) tests?,/gi) + found(/Test run with (\d+) tests? (?:in .* )?passed/gi) - skipped
  const ran = Number.isSafeInteger(count) && count > 0
  const output = (logs.slice(-5200) || 'It ended without any output') +
    (skipped ? '\nSkipped tests: ' + skipped : '') +
    (result.ok && !ran ? '\nNo test was run' : '')
  if (result.ok && ran) return { passed: true, output, count }
  return { passed: false, output, count: 0, ...explain(logs, result.ok) }
}

// Why a suite could not finish. The texts are fixed: none carries project output.
const denials: [RegExp, string][] = [
  [/XCTest not available/, 'Xcode could not prepare XCTest'],
  [/could not resolve host|failed to clone repository/i, 'The tests tried to use the network, which is off'],
  [/no space left on device|ENOSPC/i, 'There is no space left on the disk'],
  [/operation not permitted|permission denied|\bEPERM\b|\bEACCES\b/i, 'The tests tried to use something their isolation does not allow']
]
export const denial = (text: string) => denials.find(([pattern]) => pattern.test(text))?.[1]
// Whole lines that only name a test, and the part of a failure that names it.
const titles = /^\s*(?:(?:not )?ok \d+|# Subtest:)|^\S+ +(?:Test|Suite) .+ (?:started\.|(?:passed|failed) after [\d.]+ seconds.*|skipped(?:\.|: .*))$|^Test (?:Case|Suite) '/
const named = /^\S+ +(?:Test|Suite) .+? recorded an issue(?: with \d+ arguments? .+?)?(?: at [^:]+:\d+:\d+)?: |(?<=: error: )-\[[^\]]*\]/
const failure = /^.+:\d+:\d+: error: |^\S+ +Test .+ (?:failed after|recorded an issue)|: error: -\[|Executed \d+ tests?, with (?:.+ and )?[1-9]\d* failures?/m

// Only a named failure points to the code. A denial or a sudden stop needs a
// second look before anyone spends quota on correcting the change.
function explain(logs: string, finished: boolean): { cause: Cause, reason?: string } {
  if (finished || /no tests found|could not find Package\.swift/i.test(logs)) return { cause: 'missing' }
  // A test may be called «handles EACCES»: titles say nothing about what went wrong.
  const details = logs.split('\n').map(line => line.replace(named,'')).filter(line => !titles.test(line)).join('\n')
  const reason = denial(details)
  if (reason) return { cause: 'denied', reason }
  const stopped = /unexpected signal|^sandbox-exec:/m.test(logs)
  return { cause: !stopped && failure.test(logs) ? 'code' : 'interrupted' }
}
