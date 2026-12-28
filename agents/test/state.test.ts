import assert from 'node:assert/strict'
import processes from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'deadflow-state-'))
process.env.DEADFLOW_RUNS = root
const { state } = await import('../state.ts')

const lines = (...kinds: string[]) => kinds.map(kind => JSON.stringify({ kind, commit: kind.startsWith('run.') ? '' : 'c1', note: '' }) + '\n').join('')
/** What `state` says when the engine saves these events and leaves just before it is asked whether it lives. */
function leaving(t: { mock: typeof import('node:test').mock }, id: string, ...last: string[]) {
  mkdirSync(join(root, id))
  const log = join(root, id, 'events.jsonl')
  writeFileSync(log, lines('run.created', 'commit', 'approval.requested', 'decision.approved', 'integrated'))
  let asked = 0
  const mocked = t.mock.method(processes, 'spawnSync', () => {
    if (!asked++) appendFileSync(log, lines(...last))
    return { stdout: Buffer.alloc(0) }
  })
  syncBuiltinESMExports()
  try { const { name } = state(id); assert.ok(asked, 'it never asked whether the engine lives'); return name }
  finally { mocked.mock.restore(); syncBuiltinESMExports() }
}

test('a run that ends while it is being looked at is not taken for a stopped one', t => {
  assert.equal(leaving(t, 'delivered', 'merged', 'run.finished'), 'done')
  assert.equal(leaving(t, 'cancelled', 'run.cancelled'), 'cancelled')
})

test('a run whose engine left without finishing is stopped', t => {
  assert.equal(leaving(t, 'failed', 'attempt.failed'), 'stopped')
  assert.equal(leaving(t, 'killed'), 'stopped')
})
