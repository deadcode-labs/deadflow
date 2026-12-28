// Stand-in for models, compiler and app. FAKE lists the result of each check, in order: "tests:fail,qa:unverified,..."
// FAKE_REVIEW and FAKE_QA are lines added to what each one reports.
// Every call is written to calls.txt, so a test can see what was repeated.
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
const check = (name: string) => async (c: Context) => {
  const verdict = await call(c, name) as Verdict['verdict']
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
    appendFileSync(join(c.repo, 'work.txt'), `round; feedback: ${feedback.replaceAll('\n', ' ')}\n`)
    return 'done'
  },
  async verify(c) { const v = await call(c, 'tests'); return { passed: v === 'passed', report: `tests say ${v}` } },
  review: check('review'), qa: check('qa')
} satisfies Parts
