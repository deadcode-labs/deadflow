// One Codex turn on the local ChatGPT login, without the user's configuration.
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { cleanEnv, codexBinary, probeCodex } from './accounts.ts'

export type ToolCall = { server: string, tool: string, arguments: any, status: string, result?: any, error?: any }
/** An MCP server started for this turn alone. */
export type Server = { name: string, command: string, args: string[], /** Without it, all it offers. */ tools?: string[] }
export type Turn = { cwd: string, prompt: string, schema: object, /** Prefix for the files this turn leaves. */ save: string,
  /** Read-only commands, or only the tools of these servers. */ access: 'read' | Server[], minutes: number, signal: AbortSignal }
const model = 'gpt-6.2-sol'

export async function codex<T>({ cwd, prompt, schema, save, access, minutes, signal }: Turn) {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(minutes * 60_000)])
  const binary = codexBinary(), env = { ...cleanEnv(), OPENSSL_CONF: '/dev/null' }
  await probeCodex(binary, cwd, cleanEnv(), limit)
  writeFileSync(save + '.schema.json', JSON.stringify(schema))
  const off = ['apps', 'plugins', 'hooks', 'multi_agent', 'memories', ...(access === 'read' ? [] : ['shell_tool', 'unified_exec'])]
  const config = ['forced_login_method="chatgpt"', 'model_provider="openai"', 'approval_policy="never"', 'web_search="disabled"',
    'project_doc_max_bytes=0', 'model_reasoning_effort="medium"', 'features.skip_host_skill_discovery=true',
    ...(access === 'read' ? [] : access.flatMap(s => [`command=${JSON.stringify(s.command)}`, `args=${JSON.stringify(s.args)}`, ...(s.tools ? [`enabled_tools=${JSON.stringify(s.tools)}`] : []),
      'default_tools_approval_mode="approve"', 'tool_timeout_sec=240'].map(c => `mcp_servers.${s.name}.${c}`)))]
  const child = spawn(binary, ['exec', '--ephemeral', '--no-subagents', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check',
    '--json', '-s', 'read-only', '-m', model, '-C', cwd, '--output-schema', save + '.schema.json', '-o', save + '.answer.json',
    ...off.flatMap(f => ['--disable', f]), ...config.flatMap(c => ['-c', c]), '-'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const kill = () => { child.kill('SIGKILL') }
  limit.addEventListener('abort', kill, { once: true })
  let errors = ''
  child.stderr.on('data', d => { errors = (errors + d).slice(-2000) })
  child.stdin.on('error', () => {})
  child.stdin.end(prompt)
  const closed = new Promise<number | null>((done, fail) => { child.on('close', done); child.on('error', fail) })
  const lines: string[] = [], calls: ToolCall[] = [], started = Date.now()
  let usage: any
  for await (const line of createInterface({ input: child.stdout })) {
    lines.push(line)
    const event = JSON.parse(line)
    if (event.type === 'item.completed' && event.item.type === 'mcp_tool_call') calls.push(event.item)
    if (event.type === 'turn.completed') usage = event.usage
    if (event.type === 'turn.failed' || event.type === 'error') errors += '\n' + JSON.stringify(event).slice(0, 500)
  }
  const code = await closed
  limit.removeEventListener('abort', kill)
  writeFileSync(save + '.events.jsonl', lines.join('\n') + '\n')
  if (code !== 0 || !usage) throw Error(limit.aborted ? 'Codex ran out of time or was stopped' : `Codex failed (${code}): ${errors.trim()}`)
  return { answer: JSON.parse(readFileSync(save + '.answer.json', 'utf8')) as T, calls,
    spent: `${model}: ${Math.round((Date.now() - started) / 1000)} s, ${usage.input_tokens - usage.cached_input_tokens} new + ` +
      `${usage.cached_input_tokens} cached in, ${usage.output_tokens} out, ${calls.length} tool calls` }
}
