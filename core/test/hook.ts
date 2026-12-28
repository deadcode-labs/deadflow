// Stand-in for the UI: hook.ts LOG. A notification only means "look"; the log is the source.
// Keeps the last number it showed, so reopening it catches up.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const log = process.argv[2]
const seen = `${log}.seen`
let last = existsSync(seen) ? readFileSync(seen, 'utf8').split('\n').filter(Boolean).length : 0
function catchUp() {
  for (const line of readFileSync(log, 'utf8').split('\n').slice(0, -1).slice(last)) {
    const e = JSON.parse(line)
    appendFileSync(seen, `${e.seq} ${Date.now()} ${e.kind}\n`)
    last = e.seq
  }
}
appendFileSync(`${log}.hookpid`, `${process.pid}\n`)
if (process.env.HOOK_MODE === 'stuck') setInterval(() => {}, 1000)
else {
  catchUp()
  createInterface({ input: process.stdin }).on('line', catchUp)
}
