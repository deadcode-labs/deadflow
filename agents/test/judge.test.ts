import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judge as decide, type Answer } from '../real.ts'

const answer = (verdict: Answer['verdict'], ...findings: [Answer['findings'][0]['reach'], Answer['findings'][0]['harm']][]): Answer =>
  ({ verdict, findings: findings.map(([reach, harm]) => ({ defect: 'x', reach, harm })), nearby: [], criteria: [], evidence: [] })
const judge = (a: Answer, criteria: string[] = [], seesAll = true) => decide(a, criteria, seesAll)

test('only an everyday or serious defect sends the work back', () => {
  assert.equal(judge(answer('failed', ['everyday', 'minor'])).verdict, 'failed')
  assert.equal(judge(answer('failed', ['unusual', 'serious'])).verdict, 'failed')
  assert.equal(judge(answer('failed', ['unusual', 'minor'], ['everyday', 'minor'])).verdict, 'failed')
  const rare = judge(answer('failed', ['unusual', 'minor']))
  assert.equal(rare.verdict, 'passed')
  assert.match(rare.report, /^NEARBY: /)
})
test('it never turns a doubt into a pass', () => {
  assert.equal(judge(answer('unverified')).verdict, 'unverified')
  assert.equal(judge(answer('unverified', ['unusual', 'minor'])).verdict, 'unverified')
  assert.equal(judge(answer('failed')).verdict, 'failed')
  assert.equal(judge(answer('passed', ['everyday', 'minor'])).verdict, 'failed')
})
test('a pass needs every criterion', () => {
  const said = (...results: Answer['criteria'][0]['result'][]): Answer => ({ ...answer('passed'), criteria: results.map((result, i) => ({ id: `AC-${i + 1}`, result, evidence: 'x' })) })
  const two = ['one', 'two']
  assert.equal(judge(said('met', 'met'), two).verdict, 'passed')
  assert.equal(judge(said('met', 'not_met'), two, false).verdict, 'failed')
  assert.equal(judge(said('met', 'not_seen'), two).verdict, 'unverified')
  assert.equal(judge(said('met', 'not_seen'), two, false).verdict, 'passed', 'who only reads may not know')
  const missing = judge(said('met'), two)
  assert.equal(missing.verdict, 'unverified')
  assert.match(missing.report, /^NOT SEEN: AC-2: it was left without an answer\nMET: AC-1: x$/)
  const twice = said('met', 'met'); twice.criteria[1].id = 'AC-1'; twice.criteria[1].result = 'not_met'
  assert.equal(judge(twice, ['one']).verdict, 'failed', 'the worst of two answers counts')
  assert.equal(judge({ ...said('not_met'), ...answer('failed', ['unusual', 'minor']), criteria: said('not_met').criteria }, ['one']).verdict, 'failed')
  assert.equal(judge({ ...said('met'), verdict: 'unverified' }, ['one']).verdict, 'unverified')
})
