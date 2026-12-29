import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const here = import.meta.dirname
const engine = join(here, '../build/deadflow')
const lines = (p: string) => existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []
const events = (log: string) => readFileSync(log, 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

function setup(total: number, delay: number, mode = '', env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deadflow-'))
  const log = join(dir, 'events.jsonl'), pids = join(dir, 'pids')
  const start = () => {
    const p = spawn(engine, [log, 'run-1', join(here, 'hook.ts'), join(here, 'agent.ts'), String(total), String(delay), pids, mode],
      { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', d => { err += d })
    const done = new Promise<number | null>(r => p.on('close', code => { if (code) console.error(err); r(code) }))
    return { p, done }
  }
  return { log, pids, start }
}
async function until(what: string, ok: () => boolean, ms = 8000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) if (ok()) return
  assert.fail(`timed out: ${what}`)
}
const allDead = (pids: string) => lines(pids).every(p => !alive(Number(p)))
/** Every event once and in order, for the engine, the agent and the hook. */
function complete(log: string, total: number) {
  const all = events(log)
  assert.deepEqual(all.map(e => e.seq), all.map((_, i) => i + 1))
  assert.ok(all.every(e => e.stage && e.by && Math.abs(Date.now() - e.at_ms) < 120_000))
  assert.deepEqual(all.filter(e => e.agent_n).map(e => e.agent_n), Array.from({ length: total }, (_, i) => i + 1))
  assert.deepEqual(lines(`${log}.seen`).map(l => Number(l.split(' ')[0])), all.map(e => e.seq))
}

describe('engine', { concurrency: 6 }, () => {
  it('delivers events live, and integrates only after a person approves this commit', async () => {
    // Long enough for the answers to arrive before the last report, also on a busy Mac.
    const t = setup(200, 25)
    const run = t.start()
    await until('hook sees QA', () => lines(`${t.log}.seen`).some(l => l.endsWith('qa.passed')))
    assert.equal(run.p.exitCode, null, 'the hook saw it while the agent was still working')
    writeFileSync(`${t.log}.approve`, 'c1')
    await until('stale answer refused', () => events(t.log).some(e => e.kind === 'decision.refused'))
    await until('integration refused', () => events(t.log).some(e => e.agent_n === 9))
    writeFileSync(`${t.log}.approve`, 'c2')
    assert.equal(await run.done, 0)
    complete(t.log, 200)
    const kind = (n: number) => events(t.log).find(e => e.agent_n === n).kind
    assert.equal(kind(6), 'report.refused', 'QA of an old commit')
    assert.equal(kind(8), 'report.refused', 'an agent approving itself')
    assert.equal(kind(9), 'integration.refused', 'no approval yet')
    assert.equal(kind(200), 'integrated')
    const order = events(t.log).filter(e => ['decision.approved', 'integrated'].includes(e.kind))
    assert.deepEqual(order.map(e => [e.kind, e.commit]), [['decision.approved', 'c2'], ['integrated', 'c2']])
  })

  for (const mode of ['', 'stubborn'])
    it(`cancelling kills the agent and its grandchild ${mode}`, async () => {
      const t = setup(10000, 10, mode)
      const run = t.start()
      await until('running', () => lines(t.pids).length === 2 && lines(t.log).length > 5)
      assert.ok(lines(t.pids).every(p => alive(Number(p))))
      writeFileSync(`${t.log}.cancel`, '')
      assert.equal(await run.done, 0)
      await until('all dead', () => allDead(t.pids), 1000)
      assert.equal(events(t.log).at(-1).kind, 'run.cancelled')
    })

  for (let i = 0; i < 12; i++)
    it(`survives kill -9, round ${i}`, async () => {
      const t = setup(120, 4)
      for (const [kill, wait] of [150 + i * 37, 420 - i * 23].entries()) {
        const run = t.start()
        await sleep(wait)
        // The first kill can land while the agent starts. By the second there has to be work to resume, also on a busy Mac.
        if (kill) await until('work saved', () => lines(t.log).some(l => /"agent_n": ?[1-9]/.test(l)))
        run.p.kill('SIGKILL')
        await run.done
        await until('no orphans', () => allDead(t.pids), 3000)
        if (existsSync(t.log) && i % 2) appendFileSync(t.log, '{"seq":99,"run":"to')
      }
      assert.equal(await t.start().done, 0)
      complete(t.log, 120)
      const resumed = events(t.log).filter(e => e.kind === 'attempt.resumed')
      assert.ok(resumed.some(e => !e.note.endsWith(' 0')), 'a kill landed in the middle of the work')
      assert.ok(allDead(t.pids))
    })

  it('a dead hook does not stop the engine, and catches up when reopened', async () => {
    const t = setup(80, 8)
    const run = t.start()
    await until('hook', () => lines(`${t.log}.seen`).length > 5)
    process.kill(Number(lines(`${t.log}.hookpid`)[0]), 'SIGKILL')
    assert.equal(await run.done, 0)
    assert.ok(lines(`${t.log}.seen`).length < events(t.log).length)
    const again = spawn('node', [join(here, 'hook.ts'), t.log], { stdio: ['pipe', 'ignore', 'inherit'] })
    again.stdin.end()
    await new Promise(r => again.on('close', r))
    complete(t.log, 80)
  })

  it('a hook that never reads does not slow the engine', async () => {
    const t = setup(20000, 0, '', { HOOK_MODE: 'stuck' })
    const run = t.start()
    await until('more notifications than a pipe holds', () => lines(t.log).length > 15000, 40000)
    writeFileSync(`${t.log}.cancel`, '')
    assert.equal(await run.done, 0)
  })

  it('refuses a second engine on the same log', async () => {
    const t = setup(200, 10)
    const first = t.start()
    await until('running', () => lines(t.log).length > 3)
    assert.equal(await t.start().done, 3)
    writeFileSync(`${t.log}.cancel`, '')
    assert.equal(await first.done, 0)
  })
})
