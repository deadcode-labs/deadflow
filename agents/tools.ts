// What the tester uses to try a result: an MCP server with a few of its tools. DeadFlow brings one for each kind of QA,
// and a project can declare its own in .deadflow/flow.json. Both are the same data and go through the same rules.
import { existsSync } from 'node:fs'
import type { ToolCall, Server } from './codex.ts'

export type Tool = { /** Short name of the server. */ name: string, /** Absolute path of the program. */ command: string, args: string[]
  /** The only tools the tester gets; without it, all. */ tools?: string[]
  /** Those that show the result was really used: a pass needs one of them to have worked. Without it, any does. */ acts?: string[]
  /** How to use them, for the tester. */ instructions: string }
/** What each kind of QA prepares, that `args` and `instructions` can name between braces. */
export const places = {
  'mac-app': ['app', 'bundle_id', 'home', 'run'], 'ios-app': ['app', 'bundle_id', 'udid', 'run'], web: ['url', 'run'], build: ['folder', 'run']
} as const
export type Prepared = keyof typeof places
const known = new Set<string>(Object.values(places).flat())
const place = /\{([a-z_]+)\}/g

/** The first place that this kind of QA does not prepare. Other text between braces is left alone. */
export const missing = (kind: Prepared, tool: Tool) => [...tool.args, tool.instructions].flatMap(t => [...t.matchAll(place)].map(m => m[1]))
  .find(name => known.has(name) && !(places[kind] as readonly string[]).includes(name))
export const fill = (text: string, values: Record<string, string>) => text.replace(place, (whole, name) => Object.hasOwn(values, name) ? values[name] : whole)

/** Whether a tool names this place. */
export const names = (tool: Tool, name: string) => [...tool.args, tool.instructions].some(t => t.includes(`{${name}}`))

export function serve(tool: Tool, values: Record<string, string>): { server: Server, instructions: string } {
  if (!existsSync(tool.command)) throw Error(`the tester's tool ${tool.name} is not installed: there is no ${tool.command}`)
  return { server: { name: tool.name, command: tool.command, args: tool.args.map(a => fill(a, values)), tools: tool.tools }, instructions: fill(tool.instructions, values) }
}

const fingertip = { name: 'fingertip', command: '/Applications/Fingertip.app/Contents/Resources/fingertip-mcp', args: [] }
const habits = `Every action returns what changed on screen; act by alias, do not read the screen again after each one. If an alias is refused, use the new one from the reply.
Try lists longer than the screen where the request touches one. Close with end_test.`
const common = ['connect', 'end_test', 'read_screen', 'screenshot', 'tap', 'type_text', 'erase_text', 'press_button', 'submit', 'scroll', 'wait_for', 'relaunch_app']
export const builtin: Record<'mac-app' | 'ios-app' | 'web', Tool & { tools: string[], acts: string[] }> = {
  'mac-app': { ...fingertip, tools: [...common, 'select', 'set_value', 'toggle', 'list_windows'], acts: ['tap', 'select', 'submit', 'press_button'],
    instructions: `Use only the fingertip tools and only this app: connect with bundle_id "{bundle_id}", app_path "{app}" and test "deadflow-{run}".\n${habits}` },
  'ios-app': { ...fingertip, tools: [...common, 'swipe'], acts: ['tap', 'submit', 'press_button', 'swipe'],
    instructions: `Use only the fingertip tools and only this app, already installed in a simulator of its own: connect with udid "{udid}" and test "deadflow-{run}", then relaunch_app with bundle_id "{bundle_id}".
The keyboard types only what a US keyboard has, with no accents.\n${habits}` },
  // `browser` is the folder of a private copy, which no project can name.
  web: { name: 'kymo', command: '/usr/bin/env',
    args: ['HOME={browser}', 'CFFIXED_USER_HOME={browser}', '{browser}/Kymo.app/Contents/MacOS/Kymo', '--allowed-domains', 'localhost'],
    tools: ['navigate', 'back', 'forward', 'reload', 'find', 'snapshot', 'markdown', 'inspect', 'screenshot', 'click', 'dblclick', 'hover', 'drag', 'fill', 'type', 'press',
      'select', 'check', 'uncheck', 'dialog', 'scroll', 'wait_for', 'console', 'network', 'request', 'set_viewport', 'set_device'],
    acts: ['click', 'dblclick', 'fill', 'type', 'press', 'select', 'check', 'uncheck', 'drag', 'scroll'],
    instructions: `Use only the kymo tools, a browser of your own that starts empty, and only this website: {url}. Open no other address.
Every action returns what changed on the page; act by the ref of the latest find or snapshot, and wait with wait_for. When nothing happens, look at console and network.` }
}

const completed = (calls: ToolCall[]) => calls.filter(call => call.status === 'completed' && !call.error && !call.result?.isError)
/** With several tools, using the result through any of them is enough. */
export const acted = (calls: ToolCall[], tools: Tool[]) =>
  completed(calls).some(call => tools.some(t => t.name === call.server && (!t.acts || t.acts.includes(call.tool)))) ? undefined : 'QA never acted on the result'
/** A pass counts only if the calls show that this app, and no other, was really used. */
export function trustworthy(calls: ToolCall[], bundle: string, udid?: string): string | undefined {
  const done = completed(calls)
  if (!done.some(call => call.tool === 'connect' && (udid ? call.arguments?.udid === udid : call.arguments?.bundle_id === bundle))) return 'QA never connected to the app'
  if (calls.some(call => call.arguments?.bundle_id && call.arguments.bundle_id !== bundle)) return 'QA tried to use another app'
  if (calls.some(call => call.arguments?.udid && call.arguments.udid !== udid)) return 'QA tried to use another device'
  if (udid && !done.some(call => call.tool === 'relaunch_app')) return 'QA never opened the app'
  if (!done.some(call => call.tool === 'end_test')) return 'QA left no closed test as evidence'
}
const origin = (url: unknown) => { try { return new URL(String(url)).origin } catch { return undefined } }
/** The browser is held to this Mac but not to one port, so the calls have to show it stayed on this website. */
export function visited(calls: ToolCall[], url: string): string | undefined {
  const opens = (call: ToolCall) => call.tool === 'navigate'
  if (calls.some(call => opens(call) && origin(call.arguments?.url) !== origin(url))) return 'QA tried to open another address'
  if (!completed(calls).some(opens)) return 'QA never opened the website'
}
/** The first line of each answer is written by our tool from the connections it saw, not by the script. */
export function reached(calls: ToolCall[], app: string): string | undefined {
  if (!completed(calls).some(call => call.tool === 'run_script' && String(call.result?.content?.[0]?.text).split('\n')[0].match(`^reached: (.*, )?${app}:`)))
    return 'QA never reached the service'
}
