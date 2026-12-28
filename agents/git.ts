// A worktree shares the configuration of the person's repository, which can name programs to run. One with a relative
// path would be looked for among the files an agent writes, so none of them runs in what DeadFlow does there.
import { execFileSync } from 'node:child_process'

/** `env` with the hooks, the monitor and the filters of the repository off. Those of the person's own account stay as they are. */
export function guarded(cwd: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const all = execFileSync('/usr/bin/git', ['config', '--list', '--show-scope', '-z'], { cwd, env, encoding: 'utf8', maxBuffer: 20_000_000 }).split('\0')
  const own = new Map<string, string>(), theirs = new Set<string>(), hooks = new Set<string>()
  for (let i = 0; i + 1 < all.length; i += 2) {
    const [key, ...value] = all[i + 1].split('\n')
    // Newer versions of Git also take hooks from the configuration, whatever core.hooksPath says.
    const hook = /^(hook\..*)\.[^.]+$/s.exec(key)
    if (hook && /^(local|worktree)$/.test(all[i])) hooks.add(hook[1] + '.enabled')
    if (!/^filter\..*\.(clean|smudge|process|required)$/s.test(key)) continue
    if (/^(local|worktree)$/.test(all[i])) theirs.add(key)
    else own.set(key, value.join('\n'))
  }
  const off = [['core.hooksPath', '/dev/null'], ['core.fsmonitor', 'false'], ...[...hooks].map(key => [key, 'false']),
    ...[...theirs].map(key => [key, own.get(key) ?? (key.endsWith('.required') ? 'false' : '')])]
  const from = Number(env.GIT_CONFIG_COUNT ?? 0), more: NodeJS.ProcessEnv = { GIT_CONFIG_COUNT: String(from + off.length) }
  off.forEach(([key, value], i) => { more[`GIT_CONFIG_KEY_${from + i}`] = key; more[`GIT_CONFIG_VALUE_${from + i}`] = value })
  return { ...env, ...more }
}
