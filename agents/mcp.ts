// MCP server over stdio: ask for a change and follow it from a chat.
// There is no tool to approve, on purpose: that is the person's, with cli.ts approve.
import { isAbsolute } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { ask, cancel, decide, describe, known, runs, saved, state } from './state.ts'

const reply = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] })
const id = z.string().describe('Run id, like r4u7i18x')

const server = new McpServer({ name: 'deadflow', version: '0.1.0' }, { instructions:
  'DeadFlow takes a change request through analysis, development and the checks its project asks for (tests, code review, QA using it), in a Git worktree of its own. ' +
  'Flow: pedir_cambio, then ver_estado every few minutes (a run takes 10 to 30) until it is waiting_for_person. ' +
  'Then tell the person what was found, any criterion nobody saw met or tests that got weaker, and what approving will do, and give them the app if there is one, the command to see the change and the approval command. Approving is theirs alone: never do it for them, by any means.' })

server.registerTool('pedir_cambio', {
  description: 'Starts a run for one feature, bug fix or task and returns its id at once; the run goes on by itself, even if this chat closes. ' +
    'It spends the person\'s Claude and Codex subscriptions, so call it once per request they made. The project has to say how it is worked on in a committed .deadflow/flow.json.',
  inputSchema: { repo: z.string().describe('Absolute path of the Git repository. The run works in a worktree of it, on its own branch'),
    pedido: z.string().trim().min(1).describe('The request in the person\'s own words') },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
}, async ({ repo, pedido }: { repo: string, pedido: string }) => {
  if (!isAbsolute(repo)) throw Error('repo must be an absolute path')
  return reply(await ask(repo, pedido))
})

server.registerTool('ver_estado', {
  description: 'Without id, lists the latest runs. With id, tells its state (working, waiting_for_person, stopped, done, gave_up, cancelled), ' +
    'its stage, what tests, review and QA said about the current version and about each acceptance criterion, and what the person has to do.',
  inputSchema: { id: id.optional() }, annotations: { readOnlyHint: true }
}, async ({ id }: { id?: string }) => {
  if (id) { known(id); return reply(describe(id)) }
  const ids = runs()
  return reply({ total: ids.length, latest: ids.slice(0, 10).map(id => ({ id, state: state(id).name, request: saved(id).request.slice(0, 120) })) })
})

server.registerTool('devolver', {
  description: 'Sends the version that waits for the person back to development. Only when the person asked for it, with their own reason.',
  inputSchema: { id, commit: z.string().describe('Full commit the person tried, from ver_estado'), motivo: z.string().trim().min(1).describe('What the person saw or wants, in their words') },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
}, async ({ id, commit, motivo }: { id: string, commit: string, motivo: string }) => {
  return reply({ id, returned: commit, reason: await decide(id, commit, motivo) })
})

server.registerTool('cancelar', {
  description: 'Stops a run for good; it cannot be resumed. Its log and its versions are kept. Only when the person asked for it.',
  inputSchema: { id }, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false }
}, async ({ id }: { id: string }) => {
  await cancel(id)
  return reply({ id, state: 'cancelled' })
})

await server.connect(new StdioServerTransport())
