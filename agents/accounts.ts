// Checks, before any model gets a request, that it runs on the quota a personal subscription includes.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readdirSync } from 'node:fs'
import { userInfo } from 'node:os'
import type { AccountInfo, SDKControlGetUsageResponse } from '@anthropic-ai/claude-agent-sdk'

/** What a model's process gets from this one: enough to find its local session, and no keys. */
export function cleanEnv() {
  const { homedir, username } = userInfo()
  return { HOME: homedir, USER: username, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' }
}

// Part of the types of "codex app-server generate-ts" in 0.179.0.
// Only positive signs are accepted. The server never receives the request.
type Quota = {
  limitId: string | null
  primary: { usedPercent: number } | null
  secondary: { usedPercent: number } | null
  credits: { unlimited: boolean, hasCredits: boolean, balance: string | null } | null
  rateLimitReachedType: string | null
  spendControlReached: boolean | null
  planType: string | null
}

type Account = { type: string, planType?: string }
type Limits = { ordinaryUsageAllowed: boolean | null, rateLimits: Quota,
  rateLimitsByLimitId: Record<string, Quota> | null }

export function requireChatGPT(account: Account | null) {
  if (account?.type !== 'chatgpt' || !['plus', 'pro', 'prolite', 'promax'].includes(account.planType ?? ''))
    throw Error('Codex needs a local ChatGPT Plus or Pro session that can be verified')
}

export function requireIncluded(account: Account, limits: Limits) {
  const q = limits?.rateLimitsByLimitId?.codex ?? limits?.rateLimits
  const credits = q?.credits
  if (limits?.ordinaryUsageAllowed !== true || q?.limitId !== 'codex' ||
    q.planType !== account.planType || q.rateLimitReachedType !== null ||
    q.spendControlReached === true || !q.primary ||
    [q.primary, q.secondary].some(w => w && !(Number.isFinite(w.usedPercent) &&
      w.usedPercent >= 0 && w.usedPercent < 100)))
    throw Error('Codex did not confirm any included quota left for this account')
  if (credits?.hasCredits !== false || credits.unlimited !== false ||
    !(credits.balance === null || /^0(?:\.0+)?$/.test(credits.balance)))
    throw Error('Codex has extra credits, or did not say whether it does')
}

export function codexBinary() {
  const spec = '@openai/codex-' + process.platform + '-' + process.arch + '/package.json'
  const vendor = join(dirname(fileURLToPath(import.meta.resolve(spec))), 'vendor')
  const [target] = readdirSync(vendor)
  return join(vendor, target, 'bin', 'codex')
}

export async function probeCodex(binary: string, cwd: string, env: Record<string, string>, signal: AbortSignal) {
  signal.throwIfAborted()
  const child = spawn(binary, ['app-server', '--stdio', '-c', 'model_provider="openai"',
    '-c', 'mcp_servers={}', '--disable', 'plugins', '--disable', 'hooks', '--disable', 'apps'],
    { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const replies = lines[Symbol.asyncIterator]()
  const kill = () => { child.kill('SIGKILL') }
  const timeout = setTimeout(kill, 15000)
  signal.addEventListener('abort', kill, { once: true })
  child.on('error', () => lines.close())
  child.stdin.on('error', kill)
  function send(value: object) {
    child.stdin.write(JSON.stringify(value) + '\n')
  }
  async function rpc(id: number, method: string, params: object) {
    send({ id, method, params })
    for (;;) {
      const line = await replies.next()
      if (line.done) break
      const msg = JSON.parse(line.value)
      if (msg.id !== id || msg.method) continue
      if (msg.error) break
      return msg.result
    }
    throw Error('Codex could not check the ChatGPT session or its limits')
  }
  try {
    await rpc(1, 'initialize', { clientInfo: { name: 'deadflow', version: '0.1.0', title: null },
      capabilities: null })
    send({ method: 'initialized', params: {} })
    const { account } = await rpc(2, 'account/read', { refreshToken: false })
    requireChatGPT(account)
    const limits = await rpc(3, 'account/rateLimits/read',
      { supportsLunaReserve: false, excludeResetCreditDetails: true })
    requireIncluded(account, limits)
    const q: Quota = limits.rateLimitsByLimitId?.codex ?? limits.rateLimits
    return { primary: q.primary?.usedPercent, secondary: q.secondary?.usedPercent }
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', kill)
    lines.close()
    kill()
  }
}

export function requireClaude(account: AccountInfo, usage: SDKControlGetUsageResponse) {
  const plan = usage?.subscription_type
  const limits = usage?.rate_limits
  if (account?.apiProvider !== 'firstParty' ||
    (account.apiKeySource !== undefined && account.apiKeySource !== 'none') ||
    !plan || !['pro', 'max', 'ultra'].includes(plan) ||
    account.subscriptionType?.toLowerCase().replace(/^claude /, '') !== plan ||
    usage.rate_limits_available !== true)
    throw Error('Claude needs a local session of a personal subscription that can be verified')
  if (limits?.extra_usage?.is_enabled !== false)
    throw Error('Claude has extra usage enabled, or did not confirm it is off')
  const windows = [limits.five_hour, limits.seven_day, limits.seven_day_oauth_apps,
    limits.seven_day_sonnet, ...limits.model_scoped ?? []]
  if (!limits.five_hour || windows.some(w => w && (w.utilization === null ||
    !Number.isFinite(w.utilization) || w.utilization < 0 || w.utilization >= 100)))
    throw Error('Claude did not confirm any included quota left')
}
