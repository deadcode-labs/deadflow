// An iOS simulator of this run only, with the app already installed. Those of the person are never touched.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { homedir } from 'node:os'
import { requireThat, type Exec } from './exec.ts'

const xcrun = '/usr/bin/xcrun', env = { HOME: homedir() }
export async function withSimulator<T>(exec: Exec, id: string, model: string, app: string, use: (udid: string) => Promise<T>) {
  const name = 'deadflow-' + id
  const simctl = async (...args: string[]) => {
    const r = await exec('/', xcrun, ['simctl', ...args], '', env)
    requireThat(r.ok, `the simulator could not ${args[0]}: ${(r.error || r.output).trim().slice(-500)}`)
    return r.output.trim()
  }
  // One left by an attempt of this same run that ended suddenly.
  const listed: { devices: Record<string, { name: string, udid: string }[]> } = JSON.parse(await simctl('list', 'devices', '-j'))
  for (const old of Object.values(listed.devices).flat().filter(d => d.name === name)) await simctl('delete', old.udid)
  const udid = (await simctl('create', name, model)).split('\n').at(-1)!
  requireThat(/^[0-9A-F-]{36}$/.test(udid), 'the simulator was not created')
  // In a group of its own, so it finishes even when the engine kills ours. Also used when `exec` was cancelled.
  const remove = () => spawn(xcrun, ['simctl', 'delete', udid], { detached: true, stdio: 'ignore' })
  const abandon = () => { remove().unref() }
  process.once('exit', abandon)
  try {
    await simctl('bootstatus', udid, '-b')
    await simctl('install', udid, app)
    return await use(udid)
  } finally {
    await once(remove(), 'close')
    process.off('exit', abandon)
  }
}
