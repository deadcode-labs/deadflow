// MCP server for the tester of a service: runs a script as a client, which can also stop and start what the service depends on.
//   api-tools.ts '{"services":{...},"client":"client","can_stop":["kafka"]}'
// The scripts run in a container of this run, whose network reaches nothing else.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { compose, type Services } from './compose.ts'

const { services, client, can_stop }: { services: Services, client: string, can_stop: string[] } = JSON.parse(process.argv[2])

// Loaded before the script. Node announces every outgoing socket, whatever library opened it, so the script does not
// have to declare what it reached. stop() and start() ask this process, which is the one that can talk to Docker.
const reached = 'deadflow-reached ', ask = 'deadflow-ask '
const before = 'data:text/javascript,' + encodeURIComponent(`import { subscribe } from 'node:diagnostics_channel'
import { writeSync } from 'node:fs'
import { createInterface } from 'node:readline'
subscribe('net.client.socket', ({ socket }) => {
  let host = ''
  socket.on('lookup', (e, address, family, name) => { host = name })
  socket.on('connect', () => writeSync(2, '\\n${reached}' + (host || socket.remoteAddress) + ':' + socket.remotePort + '\\n'))
})
const waiting = []
createInterface({ input: process.stdin }).on('line', l => { const [done, fail] = waiting.shift(); process.stdin.unref(); l === 'ok' ? done() : fail(Error(l)) })
process.stdin.unref()
const order = what => name => new Promise((...both) => { waiting.push(both); process.stdin.ref(); writeSync(2, '\\n${ask}' + what + ' ' + name + '\\n') })
globalThis.stop = order('stop'); globalThis.start = order('start')`)
const actions: Record<string, string[]> = { stop: ['stop', '--timeout', '5'], start: ['up', '-d', '--wait', '--wait-timeout', '60', '--no-deps', '--no-build'] }
const down = new Set<string>()
async function obey(line: string) {
  const [action, name] = line.slice(ask.length).split(' ')
  if (!actions[action] || !can_stop.includes(name)) return `only these can be stopped and started: ${can_stop.join(', ') || 'none'}`
  const r = await compose(services, [...actions[action], name], { seconds: 70 })
  if (r.code) return `${action} ${name} failed: ${r.err.slice(-500).replaceAll('\n', ' ')}`
  if (action === 'stop') down.add(name); else down.delete(name)
  return 'ok'
}
const cut = (s: string, n: number) => s.length <= n ? s : `${s.slice(0, n / 2)}\n[… ${s.length - n} characters left out …]\n${s.slice(-n / 2)}`
const reply = (text: string, isError = false) => ({ content: [{ type: 'text' as const, text }], isError })
const LIMIT = 150

const server = new McpServer({ name: 'api', version: '0.1.0' })
server.registerTool('run_script', {
  description: 'Runs a JavaScript module (Node 22, with top-level await, fetch and WebSocket) as a client of the service and returns what it reached, its exit code and its output. ' +
    `It can call await stop(name) and await start(name) on: ${can_stop.join(', ') || 'nothing'}; they return when it is done, data is kept, and whatever a script leaves stopped is started again when it ends. ` +
    `Each call is a new process: print what you need to keep, such as tokens. Print the raw answers you base your verdict on. Close sockets or call process.exit() at the end. Limit: ${LIMIT} seconds.`,
  inputSchema: { purpose: z.string().describe('What this checks, in one line'), code: z.string().max(60_000) }
}, async ({ code }: { code: string }) => {
  const r = await compose(services, ['run', '--rm', '-T', '--no-deps', '-e', 'NODE_OPTIONS=--import=' + before, client,
    'timeout', '-k', '2', String(LIMIT), 'node', '--input-type=module', '--eval', code],
    { seconds: LIMIT + 20, answer: async line => line.startsWith(ask) ? await obey(line) + '\n' : undefined })
  let again = ''
  for (const name of [...down]) { const result = await obey(`${ask}start ${name}`); if (result !== 'ok') again += '\n' + result }
  const lines = r.err.split('\n'), counts = new Map<string, number>()
  for (const l of lines) if (l.startsWith(reached)) counts.set(l.slice(reached.length), (counts.get(l.slice(reached.length)) ?? 0) + 1)
  const errors = lines.filter(l => l && !l.startsWith(reached) && !l.startsWith(ask) && !/^ ?(Container|Network) /.test(l)).join('\n')
  return reply(`reached: ${[...counts].map(([to, n]) => `${to} x${n}`).join(', ') || 'nothing'}\nexit: ${r.late || r.code === 124 ? `stopped after ${LIMIT} seconds` : r.code}\n` +
    `--- output\n${cut(r.out, 16_000)}${errors && `\n--- errors\n${cut(errors, 6000)}`}${again}`)
})
server.registerTool('logs', {
  description: 'Last lines a service logged. They help to explain what a client saw; they are not proof of what a client sees.',
  inputSchema: { service: z.string().regex(/^[a-z][a-z0-9_-]*$/), lines: z.number().int().min(1).max(300) }
}, async ({ service, lines }: { service: string, lines: number }) => {
  const r = await compose(services, ['logs', '--no-color', '--no-log-prefix', '--tail', String(lines), service], { seconds: 30 })
  return reply(cut(r.out + r.err, 12_000), r.code !== 0)
})
await server.connect(new StdioServerTransport())
