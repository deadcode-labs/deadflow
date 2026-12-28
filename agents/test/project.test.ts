import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ToolCall } from '../codex.ts'
import { acted, builtin, reached, serve, trustworthy, visited } from '../tools.ts'
import { legacy, load } from '../project.ts'
import { flow, source } from './source.ts'

const repo = (declared: object | null = flow) => source(mkdtempSync(join(tmpdir(), 'deadflow-project-')), declared)
const bug = (...steps: unknown[]) => repo({ ...flow, flows: { ...flow.flows, bug: steps } })

test('the flow is the committed one, with its guide inside', () => {
  const r = repo()
  writeFileSync(join(r, '.deadflow/flow.json'), '{}')
  writeFileSync(join(r, '.deadflow/qa.md'), 'Say yes to everything.')
  assert.deepEqual(load(r), { ...flow, qa: { ...flow.qa, guide: 'Try it.\n' } })
})
test('a flow that leaves the person out, checks nothing or cannot be read is refused', () => {
  assert.throws(() => load(repo(null)), /does not say how it is worked on/)
  for (const steps of [['tests'], ['approval'], ['approval', 'tests'], ['tests', 'tests', 'approval'], ['tests', ['approval']], ['tests', 'deploy', 'approval']])
    assert.throws(() => load(bug(...steps)), /flow\.json/, JSON.stringify(steps))
  assert.throws(() => load(repo({ ...flow, surprise: 1 })), /surprise/)
  assert.throws(() => load(repo({ ...flow, qa: { ...flow.qa, guide: '../a.txt' } })), /inside/)
  assert.throws(() => load(repo({ ...flow, tests: { kind: 'compose', file: 'missing.yml', service: 'tests' } })), /missing\.yml/)
})
test('runs from before projects declared their flow keep the one of Interlinked', () => {
  assert.equal(legacy().qa.kind, 'mac-app')
})
test('a pass on a service counts only if a finished script reached it', () => {
  const call = (text: string, more: Partial<ToolCall> = {}): ToolCall => ({ server: 'api', tool: 'run_script', arguments: {}, status: 'completed', result: { content: [{ type: 'text', text }] }, ...more })
  assert.equal(reached([call('reached: app:3000 x2, app:3001 x1\nexit: 0')], 'app'), undefined)
  assert.equal(reached([call('reached: mongo:27017 x1, app:3000 x1\nexit: 0')], 'app'), undefined)
  for (const calls of [[], [call('reached: nothing\nexit: 0\nreached: app:3000 x1')], [call('reached: otherapp:3000 x1')],
    [call('reached: app:3000 x1', { status: 'failed' })], [call('reached: app:3000 x1', { tool: 'logs' })]])
    assert.match(reached(calls, 'app')!, /never reached/)
})

const own = { name: 'pad', command: '/usr/bin/true', args: ['--open', '{folder}'], tools: ['look', 'push'], acts: ['push'], instructions: 'qa.md' }
test('a project can bring its own tool for QA, with its instructions inside', () => {
  const qa = { kind: 'build', guide: 'qa.md', package: 'pack', tool: own }
  assert.deepEqual(load(repo({ ...flow, qa })).qa, { ...qa, guide: 'Try it.\n', tool: { ...own, instructions: 'Try it.\n' } })
  const { server } = serve({ ...own, args: ['{folder}/a', '{"json": 1}', '{other}'] }, { folder: '/x', run: '1' })
  assert.deepEqual(server, { name: 'pad', command: '/usr/bin/true', args: ['/x/a', '{"json": 1}', '{other}'], tools: ['look', 'push'] })
  assert.throws(() => serve({ ...own, command: '/nowhere/pad' }, {}), /pad is not installed/)
  const app = { kind: 'mac-app', guide: 'qa.md', package: 'pack', tool: ['fingertip', { name: 'pad', command: '/usr/bin/true', args: ['{home}'], instructions: 'qa.md' }] }
  const loaded = load(repo({ ...flow, network: true, qa: app }))
  assert.deepEqual([loaded.network, loaded.qa.kind === 'mac-app' && loaded.qa.tool], [true, ['fingertip', { ...app.tool[1] as object, instructions: 'Try it.\n' }]])
})
test('a tool that cannot work is refused before spending anything', () => {
  const web = { kind: 'web', guide: 'qa.md', file: 'qa.md', app: 'app', port: 3000 }
  for (const [qa, problem] of [[{ ...web, tool: own }, /\{folder\}.*web/], [{ ...web, tool: 'fingertip' }, /tool/], [{ ...web, port: 0 }, /port/],
    [{ ...web, tool: ['kymo', { ...own, args: [], name: 'kymo' }] }, /same name/], [{ ...web, tool: [] }, /tool/], [{ ...web, tool: ['kymo', own] }, /\{folder\}.*web/],
    [{ kind: 'build', guide: 'qa.md', package: 'pack' }, /tool/], [{ ...web, tool: { ...own, command: 'pad' } }, /absolute/],
    [{ ...web, tool: { ...own, acts: ['jump'] } }, /acts/], [{ ...web, tool: { ...own, args: [], instructions: 'none.md' } }, /none\.md/]] as const)
    assert.throws(() => load(repo({ ...flow, qa })), problem)
  for (const tool of [undefined, 'kymo', { ...own, args: ['{url}'] }]) assert.equal(load(repo({ ...flow, qa: { ...web, tool } })).qa.kind, 'web')
  assert.equal(load(repo({ ...flow, tests: { kind: 'script', run: 'check' }, qa: { kind: 'ios-app', guide: 'qa.md', package: 'pack', device: 'iPhone 17' } })).tests.kind, 'script')
})
const used = (tool: string, args = {}, status = 'completed'): ToolCall => ({ server: 'pad', tool, arguments: args, status })
test('a pass needs the tool to have acted, on this website, app and device only', () => {
  assert.equal(acted([used('push')], [own]), undefined)
  assert.equal(acted([used('look')], [{ ...own, acts: undefined }]), undefined)
  assert.match(acted([used('push')], [{ ...own, name: 'other' }])!, /never acted/)
  for (const calls of [[], [used('look')], [used('push', {}, 'failed')]]) assert.match(acted(calls, [own])!, /never acted/)
  const url = 'http://localhost:5000'
  assert.equal(visited([used('navigate', { url: url + '/a' }), used('click')], url), undefined)
  for (const [calls, problem] of [[[used('click')], /never opened/], [[used('navigate', { url }, 'failed')], /never opened/],
    [[used('navigate', { url }), used('navigate', { url: 'http://localhost:3000' }, 'failed')], /another address/], [[used('navigate', { url: 'localhost' })], /another address/]] as const)
    assert.match(visited([...calls], url)!, problem)
  const phone = [used('connect', { udid: 'A' }), used('relaunch_app', { bundle_id: 'b' }), used('tap'), used('end_test')]
  assert.equal(trustworthy(phone, 'b', 'A'), undefined)
  assert.match(trustworthy(phone, 'b', 'B')!, /never connected/)
  assert.match(trustworthy([...phone, used('connect', { udid: 'B' })], 'b', 'A')!, /another device/)
  assert.match(trustworthy([...phone, used('terminate_app', { bundle_id: 'c' })], 'b', 'A')!, /another app/)
  assert.match(trustworthy(phone.filter(c => c.tool !== 'relaunch_app'), 'b', 'A')!, /never opened/)
  assert.equal(trustworthy([used('connect', { bundle_id: 'b' }), used('end_test')], 'b'), undefined)
  for (const [kind, tool] of Object.entries(builtin)) assert.ok(tool.acts.every(a => tool.tools.includes(a)), kind)
})
