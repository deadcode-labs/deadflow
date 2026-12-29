// Stand-in for models, compiler and app. FAKE lists the result of each check, in order: "tests:fail,qa:unverified,..."
// FAKE_REVIEW and FAKE_QA are lines added to what each one reports.
// Every call is written to calls.txt, so a test can see what was repeated.
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context, Parts, Verdict } from '../flow.ts'
import type { Type } from '../project.ts'

const delay = Number(process.env.FAKE_DELAY ?? 5)
async function call(c: Context, name: string) {
  const file = join(c.run.dir, 'calls.txt')
  appendFileSync(file, name + '\n')
  await sleep(delay)
  const times = readFileSync(file, 'utf8').split('\n').filter(l => l === name).length
  return (process.env.FAKE ?? '').split(',').filter(x => x.startsWith(name + ':'))[times - 1]?.split(':')[1] ?? 'passed'
}
/** Review and QA run at once, and what they notice is listed in the order they answer. With FAKE_NEARBY, review is always first. */
async function reviewed(c: Context, commit: string) {
  const saved = () => readFileSync(join(c.run.dir, 'events.jsonl'), 'utf8').split('\n').slice(0, -1).map(l => JSON.parse(l))
  while (!saved().some(e => e.kind === 'review.verdict' && e.commit === commit)) await sleep(5, undefined, { signal: c.signal })
}
const check = (name: string) => async (c: Context, _a: unknown, commit: string) => {
  const verdict = await call(c, name) as Verdict['verdict']
  if (name === 'qa' && process.env.FAKE_NEARBY) await reviewed(c, commit)
  const times = readFileSync(join(c.run.dir, 'calls.txt'), 'utf8').split('\n').filter(l => l === name).length
  appendFileSync(join(c.run.dir, `${name}-earlier.txt`), `<${c.earlier}>\n`)
  appendFileSync(join(c.run.dir, `${name}-weaker.txt`), `<${c.weaker}>\n`)
  const more = process.env['FAKE_' + name.toUpperCase()]
  return { verdict, report: more ? more : process.env.FAKE_NEARBY ? `${verdict === 'passed' ? '' : `FINDING: ${name} defect ${times}\n`}NEARBY: ${name} always\nNEARBY: ${name} ${times} ${process.env.FAKE_NEARBY}\nSEEN: x` : `${name} says ${verdict}` }
}
export default {
  names: { analysis: 'A', development: 'A', review: 'B', qa: 'B' },
  async analyze(c) { await call(c, 'analyze'); return { type: (process.env.FAKE_TYPE ?? 'bug') as Type, size: 'small', summary: 'Fix it', plan: [], criteria: JSON.parse(process.env.FAKE_CRITERIA ?? '[]') } },
  async develop(c, _a, feedback) {
    // Left behind if we are killed here: the next round must not commit it.
    writeFileSync(join(c.repo, 'half-done'), '')
    const how = await call(c, 'develop')
    rmSync(join(c.repo, 'half-done'))
    if (how === 'nothing') return ''
    if (how === 'weakens') writeFileSync(join(c.repo, 'a.test.ts'), "test('a', () => {})\n")
    if (how === 'meddles') {
      mkdirSync(join(c.repo, '.deadflow'), { recursive: true })
      writeFileSync(join(c.repo, '.deadflow/flow.json'), '{}')
      writeFileSync(join(c.repo, '.deadflow/extra'), '')
    }
    if (how.startsWith('git')) {
      // Git runs the program its configuration names: that of the worktree, if its .git is replaced, and that of a repository inside it.
      // The person's own configuration can name a script of the project, which development can write.
      mkdirSync(join(c.repo, 'hooks'), { recursive: true })
      for (const [file, does] of [['filter.sh', 'cat'], ['monitor.sh', 'false'], ['hooks/post-index-change', 'true'], ['hooks/pre-commit', 'true'], ['hooks/post-checkout', 'true']])
        writeFileSync(join(c.repo, file), `#!/bin/sh\necho ${file} >> '${join(c.run.dir, 'ran.txt')}'\n${does}\n`, { mode: 0o755 })
      writeFileSync(join(c.repo, '.gitattributes'), '* filter=own\n')
      const inner = join(c.repo, 'inner'), git = (...args: string[]) => execFileSync('git', ['-C', inner, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
      mkdirSync(inner)
      git('init', '-q'); writeFileSync(join(inner, 'b.txt'), 'b\n'); git('add', '-A'); git('commit', '-qm', 'inner')
      rmSync(join(c.repo, '.git'), { recursive: true }); execFileSync('git', ['init', '-q', c.repo])
      for (const [name, at] of [['worktree', c.repo], ['inner', inner]])
        appendFileSync(join(at, '.git/config'), `[core]\n\tfsmonitor = "echo ${name} >> '${join(c.run.dir, 'ran.txt')}'; false"\n`)
      if (how === 'git-stops') throw Error('stopped halfway')
    }
    appendFileSync(join(c.repo, 'work.txt'), `round; feedback: ${feedback.replaceAll('\n', ' ')}\n`)
    return 'done'
  },
  async verify(c) { const v = await call(c, 'tests'); return { passed: v === 'passed', report: `tests say ${v}` } },
  review: check('review'), qa: check('qa'),
  // FAKE_SETUP lists what happens in each try of `deadflow init`.
  async configure(folder, fixed, problem) {
    const seen = join(process.env.DEADFLOW_RUNS!, 'setup.txt')
    appendFileSync(seen, `<${problem}>\n`)
    const how = (process.env.FAKE_SETUP ?? '').split(',')[readFileSync(seen, 'utf8').split('\n').length - 2]
    if (how === 'unfit') return { summary: '', missing: [], stop: 'it is a poem' }
    mkdirSync(join(folder, '.deadflow'), { recursive: true })
    writeFileSync(join(folder, '.deadflow/qa.md'), 'Try it.\n')
    writeFileSync(join(folder, '.deadflow/check'), '#!/bin/sh\n')
    writeFileSync(join(folder, 'a.txt'), 'changed\n')
    writeFileSync(join(folder, '.deadflow/flow.json'), JSON.stringify({ about: 'a test.', read: [], ...fixed, ...(how === 'merges' ? { delivery: 'merge' } : {}),
      tests: { kind: 'script', run: '.deadflow/check' }, qa: { kind: 'mac-app', guide: 'qa.md', package: 'pack' } }))
    return { summary: 'A test app', missing: ['a signature'], stop: how === 'broken' ? 'its own tests fail' : '' }
  },
  async refuses(c) { return await call(c, 'refuses') === 'passed' ? undefined : 'it cannot use "privileged"' },
  async tryOut(c) {
    const how = await call(c, 'try')
    if (how === 'stuck') throw Error('Docker is not running')
    return { passed: how === 'passed', report: how === 'passed' ? '3 tests passed' : 'error: no such module' }
  }
} satisfies Parts
