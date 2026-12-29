import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { uncommitted } from '../git.ts'
import { repositoryOf } from '../run.ts'
import { git, source } from './source.ts'

const folder = () => realpathSync(mkdtempSync(join(tmpdir(), 'deadflow-git-')))
/** A repository with a submodule in `sub`, which has another in `deep`. */
function nested() {
  const root = folder(), [repo, middle, last] = ['whole', 'middle', 'last'].map(name => source(join(root, name)))
  const local = ['-c', 'protocol.file.allow=always', 'submodule', '--quiet']
  for (const [to, from, path] of [[middle, last, 'deep'], [repo, middle, 'sub']]) { git(to, ...local, 'add', from, path); git(to, 'commit', '-qm', path) }
  git(repo, ...local, 'update', '--init', '--recursive')
  return { root, repo, sub: join(repo, 'sub'), deep: join(repo, 'sub/deep') }
}
/** It has to say the same as Git, which these repositories give nothing to run. */
function says(repo: string, expected: boolean, why: string) {
  assert.equal(git(repo, 'status', '--porcelain') !== '', expected, `Git itself: ${why}`)
  assert.equal(uncommitted(repo), expected, why)
}

test('a submodule counts as changed by the rules of Git', () => {
  const { repo, sub } = nested()
  const changes: Record<string, [() => void, () => void]> = {
    modified: [() => writeFileSync(join(sub, 'a.txt'), 'edited\n'), () => git(sub, 'checkout', '-q', '--', 'a.txt')],
    untracked: [() => writeFileSync(join(sub, 'new.txt'), ''), () => rmSync(join(sub, 'new.txt'))],
    commit: [() => git(sub, 'commit', '-q', '--allow-empty', '-m', 'other'), () => git(sub, 'reset', '-q', '--hard', 'HEAD~1')]
  }
  const during = (change: string, expected: boolean, why: string) => { changes[change][0](); says(repo, expected, `${change}, ${why}`); changes[change][1]() }
  says(repo, false, 'clean')
  for (const [rule, seen] of [['none', ['modified', 'untracked', 'commit']], ['untracked', ['modified', 'commit']], ['dirty', ['commit']], ['all', []]] as [string, string[]][]) {
    git(repo, 'config', '--file', '.gitmodules', 'submodule.sub.ignore', rule); git(repo, 'commit', '-qam', rule)
    for (const change in changes) during(change, seen.includes(change), `${rule} in .gitmodules`)
  }
  // .gitmodules still says "all", and the configuration goes first.
  git(repo, 'config', 'submodule.sub.ignore', 'none'); during('untracked', true, 'none in the configuration')
  git(repo, 'config', 'status.showUntrackedFiles', 'no'); during('untracked', true, 'none in the configuration, without untracked files')
  git(repo, 'config', '--unset', 'submodule.sub.ignore')
  git(repo, 'config', '--file', '.gitmodules', '--unset', 'submodule.sub.ignore'); git(repo, 'commit', '-qam', 'no rule')
  during('untracked', false, 'without untracked files'); during('modified', true, 'without untracked files')
  git(repo, 'config', '--unset', 'status.showUntrackedFiles')
  git(repo, 'config', 'diff.ignoreSubmodules', 'dirty'); during('modified', false, 'dirty for all'); during('commit', true, 'dirty for all')
  git(repo, 'config', '--unset', 'diff.ignoreSubmodules')
  // What is about to be committed is always seen.
  changes.commit[0](); git(repo, 'add', 'sub'); git(repo, 'config', 'submodule.sub.ignore', 'all')
  says(repo, true, 'another commit in the index')
})

test('looks inside nested submodules, from any folder, and not in those that are not there', () => {
  const { root, repo, sub, deep } = nested()
  writeFileSync(join(deep, 'new.txt'), '')
  says(repo, true, 'nested'); says(join(repo, '.deadflow'), true, 'from a folder inside')
  git(repo, 'config', 'submodule.sub.ignore', 'untracked'); says(repo, false, 'nested and untracked')
  git(sub, 'config', 'submodule.deep.ignore', 'none'); says(repo, true, 'nested, by the rule of the one around it')
  const other = join(root, 'other')
  git(root, 'clone', '-q', repo, other); says(other, false, 'not initialized')
})

test('the name of a folder can end in a space', () => {
  const { root, repo } = nested(), spaced = repo + ' '
  renameSync(repo, spaced)
  says(spaced, false, 'clean')
  writeFileSync(join(spaced, 'sub/new.txt'), ''); says(spaced, true, 'untracked in the submodule')
  assert.equal(repositoryOf(spaced), spaced)
  const work = join(root, 'work'), apart = join(root, 'apart ')
  mkdirSync(work); git(root, 'init', '-q', '--separate-git-dir', apart, work)
  assert.equal(repositoryOf(work), apart)
})

test('nothing that the repository or its submodules configure runs', () => {
  const { root, repo, sub, deep } = nested(), ran = join(root, 'ran'), script = join(root, 'mark.sh')
  writeFileSync(script, `#!/bin/sh\ntouch '${ran}'\ncat\n`, { mode: 0o755 })
  // Each has a filter with a name of its own, so turning off that of one does nothing for the others.
  for (const [i, at] of [repo, sub, deep].entries()) {
    writeFileSync(join(git(at, 'rev-parse', '--absolute-git-dir'), 'info/attributes'), `* filter=own${i}\n`)
    git(at, 'config', `filter.own${i}.clean`, script); git(at, 'config', 'core.fsmonitor', script)
  }
  // What a command of Git started with -c leaves to the programs it starts, and a variable that makes `git config` read another file.
  const asked = { GIT_CONFIG_PARAMETERS: `'submodule.sub.ignore'='none' 'diff.ignoreSubmodules'='none' 'core.fsmonitor'='${script}'` }
  for (const more of [{}, asked, { GIT_CONFIG: '/dev/null' }]) {
    const env = { ...process.env, ...more }, why = Object.keys(more).join()
    // The same content with another date, so Git has to read it.
    for (const at of [repo, sub, deep]) writeFileSync(join(at, 'a.txt'), 'a\n')
    assert.equal(uncommitted(repo, env), false, why); assert.ok(!existsSync(ran), why)
    writeFileSync(join(deep, 'a.txt'), 'b\n')
    assert.equal(uncommitted(repo, env), true, why); assert.ok(!existsSync(ran), why)
  }
})

test('the preferences given to the command that started it count, and the repository it points at is not that of the submodules', () => {
  const { repo, sub } = nested(), given = (more: Record<string, string>) => uncommitted(repo, { ...process.env, ...more })
  const common = { GIT_COMMON_DIR: join(repo, '.git') }
  assert.equal(given(common), false)
  writeFileSync(join(sub, 'a.txt'), 'edited\n')
  assert.equal(given(common), true)
  assert.equal(given({ GIT_CONFIG_PARAMETERS: "'submodule.sub.ignore'='dirty'" }), false)
  assert.equal(given({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'submodule.sub.ignore', GIT_CONFIG_VALUE_0: 'dirty' }), false)
})
