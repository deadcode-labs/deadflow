// Simulated agent: agent.ts RESUME_AFTER TOTAL DELAY_MS PID_FILE [stubborn]
// Emits a fixed script of numbered reports and keeps a grandchild alive, as a real agent would.
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const [after, total, delay] = process.argv.slice(2, 5).map(Number)
const pidFile = process.argv[5]
const stubborn = process.argv[6] === 'stubborn'
const child = spawn('sleep', ['600'], { stdio: 'ignore' })
appendFileSync(pidFile, `${process.pid}\n${child.pid}\n`)

const quit = (code: number) => { child.kill('SIGKILL'); process.exit(code) }
process.stdin.resume()
process.stdin.on('end', () => { if (!stubborn) quit(1) })
process.stdout.on('error', () => { if (!stubborn) quit(1) })

const script: Record<number, [string, string]> = {
  1: ['commit', 'c1'], 2: ['tests.passed', 'c1'], 3: ['qa.unverified', 'c1'],
  4: ['commit', 'c2'], 5: ['tests.passed', 'c2'], 6: ['qa.passed', 'c1'],
  7: ['qa.passed', 'c2'], 8: ['decision.approved', 'c2'], 9: ['integrate', 'c2'],
}
for (let n = after + 1; n <= total; n++) {
  const [kind, commit] = n === total ? ['integrate', 'c2'] : script[n] ?? ['progress', '']
  process.stdout.write(JSON.stringify({ n, stage: 'work', by: 'simulated', kind, commit, note: `step ${n} ñ` }) + '\n')
  await sleep(delay)
}
quit(0)
