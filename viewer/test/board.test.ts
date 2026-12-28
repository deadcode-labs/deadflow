import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Event } from '../../agents/notices.ts'
import { board, items, type Board } from '../board.ts'

const groups = [['tests'], ['review', 'qa']]
/** One event per line of `stage kind commit note`, a second apart. A `-` is an event about no version. */
const events = (text: string): Event[] => text.trim().split('\n').map((line, i) => {
  const [, stage, kind, commit, note] = line.trim().match(/^(\S+) (\S+) (\S+) ?(.*)$/)!
  return { at_ms: i * 1000, agent_n: i, stage, kind, commit: commit === '-' ? '' : commit, note: note.replaceAll('⏎', '\n') }
})
const cells = (b: Board) => b.lanes.map(l => l.columns.flat().map(c => `${c.stage}:${c.status}`).join(' '))
const cell = (b: Board, version: number, stage: string) => b.lanes[version - 1].columns.flat().find(c => c.stage === stage)!

const analyzed = `
  run run.created -
  analysis stage.started -
  analysis progress - model: 1 turns
  analysis criteria.frozen - hash⏎AC-1: one⏎AC-2: two
  analysis analysis.done - bug, small: Fix it: now
  analysis flow.required - tests,review,qa
  development stage.started - attempt 1`
const tested = `${analyzed}
  development progress - model: 2 turns⏎DOUBT: not sure
  development commit c1 It is done
  tests stage.started c1
  tests tests.passed c1 all good
  review stage.started c1
  qa stage.started c1`

test('reads each kind of line of a report, and keeps as text what it does not know', () => {
  assert.deepEqual(items([
    'FINDING: (everyday, serious) it breaks: always', 'NEARBY: (unusual, minor) odd', 'NEARBY: another', 'NOT MET: AC-1: no', 'NOT SEEN: AC-12: hidden', 'MET: AC-2: yes', 'SEEN: x',
    'WEAKER TESTS: a.test.ts: 1 fewer assertion', 'NOBODY SAW IT MET: AC-3: three', 'EARLIER VERSION d2df2f3b, qa: NEARBY: (unusual, minor) old', '', 'It had answered passed.'
  ].join('\n')), [
    { kind: 'finding', about: 'everyday, serious', text: 'it breaks: always' }, { kind: 'nearby', about: 'unusual, minor', text: 'odd' }, { kind: 'nearby', text: 'another' },
    { kind: 'not met', about: 'AC-1', text: 'no' }, { kind: 'not seen', about: 'AC-12', text: 'hidden' }, { kind: 'met', about: 'AC-2', text: 'yes' }, { kind: 'seen', text: 'x' },
    { kind: 'weaker', text: 'a.test.ts: 1 fewer assertion' }, { kind: 'nobody', about: 'AC-3', text: 'three' },
    { kind: 'nearby', about: 'version d2df2f3b, qa; unusual, minor', text: 'old' }, { kind: 'text', text: 'It had answered passed.' }
  ])
})

test('a run that has just begun has no versions, and one being written has no commit', () => {
  assert.deepEqual(board([], true, groups).lanes, [])
  assert.equal(board([], true, groups).analysis.status, 'pending')
  assert.equal(board(events('run run.created -\nanalysis stage.started -'), true, groups).analysis.status, 'running')
  const b = board(events(analyzed), true, groups)
  assert.deepEqual([b.analysis.type, b.analysis.size, b.analysis.summary, b.analysis.usage], ['bug', 'small', 'Fix it: now', 'model: 1 turns'])
  assert.deepEqual(cells(b), ['development:running tests:pending review:pending qa:pending approval:pending delivery:pending'])
  assert.equal(b.lanes[0].commit, undefined)
})

test('shows a verdict as soon as it arrives, while the other check goes on', () => {
  const b = board(events(`${tested}
    review progress - other: 3 s
    review review.verdict c1 failed: FINDING: (everyday, serious) bad⏎NOT MET: AC-1: no⏎MET: AC-2: yes`), true, groups)
  assert.deepEqual(cells(b), ['development:passed tests:passed review:failed qa:running approval:pending delivery:pending'])
  assert.deepEqual(b.lanes[0].back, { column: 2, by: ['review'] })
  assert.deepEqual(b.lanes[0].criteria, [{ id: 'AC-1', text: 'one', review: 'not met', qa: undefined }, { id: 'AC-2', text: 'two', review: 'met', qa: undefined }])
  const review = cell(b, 1, 'review')
  assert.deepEqual([review.usage, review.from, review.to], ['other: 3 s', 11_000, 14_000])
  assert.deepEqual(cell(b, 1, 'development').doubts, ['not sure']); assert.equal(cell(b, 1, 'tests').output, 'all good')
})

test('without an engine, what had begun was cut short', () => {
  assert.match(cells(board(events(tested), false, groups))[0], /review:interrupted qa:interrupted/)
  assert.match(cells(board(events(analyzed), false, groups))[0], /^development:interrupted/)
})

test('a check that could not tell and runs again no longer shows its old answer', () => {
  const unsure = `${tested}
    qa qa.verdict c1 unverified: NOT SEEN: AC-1: hidden
    qa qa.unverified c1`
  assert.equal(cell(board(events(unsure), false, groups), 1, 'qa').status, 'unverified')
  const again = cell(board(events(`${unsure}\nqa stage.started c1`), true, groups), 1, 'qa')
  assert.equal(again.status, 'running'); assert.deepEqual(again.items, [])
  assert.equal(board(events(unsure), false, groups).lanes[0].back, undefined)
})

const second = `${tested}
  review review.verdict c1 passed: NEARBY: old
  qa qa.verdict c1 passed: SEEN: x
  review review.passed c1
  qa qa.passed c1
  approval approval.requested c1 NEARBY: old
  approval decision.returned c1 the list⏎jumps
  development stage.started - attempt 2
  development commit c2 Better
  tests tests.weakened c2 WEAKER TESTS: a.test.ts: 1 fewer assertion
  tests stage.started c2
  tests tests.failed c2 no`

test('each version keeps its own results, and says who sent it back', () => {
  const b = board(events(second), true, groups)
  assert.deepEqual(cells(b), [
    'development:passed tests:passed review:passed qa:passed approval:returned delivery:pending',
    'development:passed tests:failed review:pending qa:pending approval:pending delivery:pending'
  ])
  assert.deepEqual(b.lanes.map(l => l.back), [{ column: 3, by: ['approval'] }, { column: 1, by: ['tests'] }])
  assert.deepEqual(cell(b, 1, 'approval').items, [{ kind: 'text', text: 'the list\njumps' }, { kind: 'nearby', text: 'old' }])
  assert.equal(cell(b, 2, 'tests').items[0].kind, 'weaker')
  assert.deepEqual(cell(b, 2, 'development').doubts, [], 'the doubts of the first version are not of the second')
})

test('delivering is only an intention until it is confirmed', () => {
  const approved = `${tested}
    approval approval.requested c1
    approval decision.approved c1
    integration integrated c1`
  assert.match(cells(board(events(approved), true, groups))[0], /approval:approved delivery:running$/)
  const b = board(events(`${approved}\nintegration pull_request.opened c1 https://github.com/a/b/pull/1`), false, groups)
  assert.equal(cell(b, 1, 'delivery').status, 'delivered')
})

test('a run from before criteria were frozen, that gave up', () => {
  const b = board(events(`${tested.replace(/.*criteria\.frozen.*\n/, '')}\ndevelopment rounds.exhausted c1 3 rounds`), false, groups)
  assert.deepEqual(b.lanes[0].criteria, []); assert.equal(b.exhausted, '3 rounds')
})
