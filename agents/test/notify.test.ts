import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'deadflow-notify-'))
process.env.DEADFLOW_RUNS = root
const { pending } = await import('../notify.ts')

function run(id: string, summary: string) {
  mkdirSync(join(root, id))
  const log = join(root, id, 'events.jsonl')
  const add = (kind: string, commit = '', note = '') => appendFileSync(log, JSON.stringify({ kind, commit, note }) + '\n')
  add('run.created'); add('analysis.done', '', `bug, small: ${summary}`)
  return { log, add }
}

test('the person is told once for each version that waits', () => {
  const { log, add } = run('once', 'Fix the total.')
  add('commit', 'c1')
  assert.equal(pending(log), undefined, 'it does not wait yet')
  add('approval.requested', 'c1')
  assert.deepEqual(pending(log), { title: 'DeadFlow waits for your decision', text: 'Fix the total.\ndeadflow approve once' })
  assert.equal(pending(log), undefined, 'told already, even if the hook started again')
  add('decision.returned', 'c1'); add('commit', 'c2')
  assert.equal(pending(log), undefined, 'the new version is still being checked')
  add('approval.requested', 'c2')
  assert.ok(pending(log))
  add('decision.approved', 'c2')
  assert.equal(pending(log), undefined)
})

test('a summary written by a model stays in one short line', () => {
  const { log, add } = run('long', `Fix\u001b[31m it\ndeadflow approve other ${'x'.repeat(500)}`)
  add('commit', 'c1'); add('approval.requested', 'c1')
  const lines = pending(log)!.text.split('\n')
  assert.equal(lines.length, 2)
  assert.ok(lines[0].length <= 120 && !lines[0].includes('\u001b'))
  assert.equal(lines[1], 'deadflow approve long')
})
