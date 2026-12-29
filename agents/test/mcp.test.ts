import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { quiet, patience, source as createSource } from './source.ts'

async function setup(env: Record<string, string> = {}, declared?: null) {
  const root = mkdtempSync(join(tmpdir(), 'deadflow-mcp-')), source = createSource(root, declared)
  const all = { ...process.env, DEADFLOW_RUNS: root, DEADFLOW_PARTS: join(import.meta.dirname, 'fake.ts'), DEADFLOW_HOOK: quiet, FAKE: '', FAKE_DELAY: '5', ...env }
  const connect = async (server = join(import.meta.dirname, '../mcp.ts')) => {
    const client = new Client({ name: 'test', version: '1' })
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: all }))
    return client
  }
  let client = await connect(), id = ''
  const raw = (name: string, args: object = {}) => client.callTool({ name, arguments: { ...args } }) as Promise<{ isError?: boolean, content: { text: string }[] }>
  const call = async (name: string, args: object = {}) => {
    const r = await raw(name, args)
    assert.ok(!r.isError, JSON.stringify(r.content))
    const value = JSON.parse(r.content[0].text)
    if (name === 'pedir_cambio') id = value.id
    return value
  }
  const file = (name: string) => join(root, id, name)
  const engine = () => execFileSync('pgrep', ['-f', `build/deadflow ${file('events.jsonl')}`], { encoding: 'utf8' }).trim()
  after(async () => { if (id) writeFileSync(file('events.jsonl.cancel'), ''); await client.close() })
  return { root, source, call, file, tools: () => client.listTools(), close: () => client.close(), reopen: async (server?: string) => { client = await connect(server) },
    shell: (command: string) => execFileSync('/bin/sh', ['-c', command], { env: all, encoding: 'utf8' }),
    cli: (...args: string[]) => execFileSync('node', [join(import.meta.dirname, '../run.ts'), ...args], { env: all, encoding: 'utf8' }),
    kill: async () => { process.kill(Number(engine()), 'SIGKILL'); while ((await call('ver_estado', { id })).engine_running) await sleep(20) },
    refuses: async (name: string, args: object, why: RegExp) => { const r = await raw(name, args); assert.ok(r.isError); assert.match(r.content[0].text, why) },
    async until(state: string, versions = 0) {
      let s
      for (const end = Date.now() + patience; Date.now() < end; await sleep(30)) if ((s = await call('ver_estado', { id })).state === state && s.versions >= versions) return s
      assert.fail(`never ${state}: ${JSON.stringify(s)}`)
    } }
}

describe('mcp', { concurrency: 5 }, () => {
  it('has the four tools and none to approve', async () => {
    const t = await setup()
    assert.deepEqual((await t.tools()).tools.map((x: { name: string }) => x.name).sort(), ['cancelar', 'devolver', 'pedir_cambio', 'ver_estado'])
    assert.deepEqual(await t.call('ver_estado'), { total: 0, latest: [] })
    await t.refuses('ver_estado', { id: '../source' }, /no run/)
    await t.refuses('pedir_cambio', { repo: 'source', pedido: 'x' }, /absolute/)
    await t.refuses('pedir_cambio', { repo: t.root, pedido: 'x' }, /not a git repository/)
  })

  it('the run outlives the server, can be sent back, and only the command approves', async () => {
    const t = await setup({ FAKE_DELAY: '200' })
    writeFileSync(join(t.source, 'a.txt'), 'edited\n')
    const { id, from, warning } = await t.call('pedir_cambio', { repo: t.source, pedido: 'fix' })
    assert.match(from, /^main at /); assert.match(warning, /uncommitted/)
    assert.equal((await t.call('ver_estado', { id })).state, 'working')
    await t.refuses('devolver', { id, commit: 'x', motivo: 'no' }, /is working/)
    await t.close()
    const log = () => readFileSync(t.file('events.jsonl'), 'utf8')
    for (const end = Date.now() + patience; !log().includes('approval.requested'); await sleep(30)) assert.ok(Date.now() < end, 'died with the server')
    await t.reopen()
    const first = await t.until('waiting_for_person')
    assert.equal(first.qa, 'passed: qa says passed'); assert.ok(first.engine_running)
    assert.equal(first.checks, 'tests,review,qa')
    assert.match(first.see_the_change, new RegExp(`cli.ts'? diff ${id} ${first.commit}$`))
    assert.match(first.for_the_person, new RegExp(`approve ${id} ${first.commit}$`))
    await t.refuses('devolver', { id, commit: 'x', motivo: 'no' }, /version waiting is/)
    assert.equal((await t.call('devolver', { id, commit: first.commit, motivo: 'the list\njumps' })).reason, 'the list\njumps')
    const second = await t.until('waiting_for_person', 2)
    assert.notEqual(second.commit, first.commit)
    assert.equal(second.change, 'done')
    // Each version adds a line. The command of the first report still shows the first one.
    assert.match(t.shell(first.see_the_change), /\n@@ -0,0 \+1 @@\n/); assert.match(t.shell(second.see_the_change), /\n@@ -0,0 \+1,2 @@\n/)
    assert.deepEqual(second.rejected_before, [`${first.commit.slice(0, 8)} person: the list\njumps`])
    t.cli('approve', id, second.commit)
    const { result } = await t.until('done')
    assert.match(result, /in the branch deadflow/)
    assert.match(result, new RegExp(` merge ${second.commit}$`))
    await t.refuses('cancelar', { id }, /already ended/)
    assert.equal((await t.call('ver_estado')).latest[0].state, 'done')
  })

  it('the command to see the change works as it is shown, also from a folder with spaces and quotes', async () => {
    const t = await setup(), { id } = await t.call('pedir_cambio', { repo: t.source, pedido: 'fix' })
    await t.until('waiting_for_person')
    // A copy, because Node follows a link to the real folder.
    const here = join(import.meta.dirname, '../..'), installed = join(t.root, "it's a copy")
    for (const part of ['agents', 'viewer']) cpSync(join(here, part), join(installed, part), { recursive: true, filter: f => basename(f) !== 'node_modules' })
    symlinkSync(join(here, 'agents/node_modules'), join(installed, 'agents/node_modules'))
    await t.close(); await t.reopen(join(installed, 'agents/mcp.ts'))
    const { see_the_change, for_the_person } = await t.call('ver_estado', { id })
    assert.match(see_the_change, /^node '.*a copy\/agents\/cli\.ts' diff /); assert.match(for_the_person, /a copy\/agents\/cli\.ts' approve /)
    assert.match(t.shell(see_the_change), /^diff --git a\/work\.txt b\/work\.txt\n[^]*\n\+round; feedback/)
  })

  it('sends back and cancels with the engine stopped', async () => {
    const t = await setup()
    const { id } = await t.call('pedir_cambio', { repo: t.source, pedido: 'fix' })
    const { commit } = await t.until('waiting_for_person')
    await t.kill()
    const still = await t.call('ver_estado', { id })
    assert.equal(still.state, 'waiting_for_person')
    assert.match(still.for_the_person, new RegExp(`cli.ts'? approve ${id} ${commit}$`))
    await t.call('devolver', { id, commit, motivo: 'again' })
    await t.until('waiting_for_person', 2)
    await t.kill()
    assert.equal((await t.call('cancelar', { id })).state, 'cancelled')
    assert.equal((await t.until('cancelled')).engine_running, false)
  })

  it('cancels while it works, and says why a run stopped or gave up', async () => {
    const [slow, broken, bad] = await Promise.all([setup({ FAKE_DELAY: '3000' }), setup({ FAKE: 'develop:nothing' }), setup({ FAKE: 'tests:failed,'.repeat(9) })])
    const [a] = await Promise.all([slow, broken, bad].map(t => t.call('pedir_cambio', { repo: t.source, pedido: 'fix' })))
    await slow.call('cancelar', { id: a.id })
    await slow.until('cancelled')
    assert.match((await broken.until('stopped')).error, /without changing/)
    const gaveUp = await bad.until('gave_up')
    assert.match(gaveUp.result, /person has to look/)
    assert.equal(gaveUp.rejected_before.length, 5)
    assert.match(gaveUp.rejected_before[0], /tests: tests say failed$/)
  })

  it('refuses a project that does not say how it is worked on, before creating anything', async () => {
    const t = await setup({}, null)
    await t.refuses('pedir_cambio', { repo: t.source, pedido: 'fix' }, /does not say how it is worked on/)
    assert.equal((await t.call('ver_estado')).total, 0)
  })
})
