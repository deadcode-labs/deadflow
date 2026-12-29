// A small repository with its own flow, to start runs from.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The hook of the runs in the tests: the real one would show the person notifications. */
export const quiet = join(import.meta.dirname, '../../core/test/hook.ts')
/** How long a test waits for something a run has to do, in ms. Only one that never comes takes it all: the suites run at the same time and slow each other down. */
export const patience = 30_000
export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
export const flow = {
  about: 'a test.', read: [], delivery: 'merge',
  flows: { bug: ['tests', ['review', 'qa'], 'approval'], feature: ['review', 'tests', 'qa', 'approval'], task: ['tests', 'review', 'approval'] },
  tests: { kind: 'swift', folder: 'mac' }, qa: { kind: 'mac-app', guide: 'qa.md', package: 'pack' }
}
/** With `null`, a project that says nothing about its flow. */
export function source(root: string, declared: object | null = flow) {
  const repo = join(root, 'source')
  execFileSync('git', ['init', '-q', '-b', 'main', repo])
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  if (declared) {
    mkdirSync(join(repo, '.deadflow'))
    writeFileSync(join(repo, '.deadflow/flow.json'), JSON.stringify(declared))
    writeFileSync(join(repo, '.deadflow/qa.md'), 'Try it.\n')
  }
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base')
  return repo
}
