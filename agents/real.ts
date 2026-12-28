// The real participants: Claude analyzes and develops, Codex reviews and tests, so no model approves its own work.
// What they know about a project is only what its .deadflow says.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { claude } from './claude.ts'
import { codex } from './codex.ts'
import { list as numbered, named } from './criteria.ts'
import type { Analysis, Context, Parts, Verdict } from './flow.ts'
import type { Setup } from './init.ts'
import { refuses, runTests, tryOut, withBench } from './kinds.ts'

const object = (properties: Record<string, object>) =>
  ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const strings = { type: 'array', items: { type: 'string' } }
const analysisSchema = object({
  type: { type: 'string', enum: ['bug', 'feature', 'task'] }, size: { type: 'string', enum: ['small', 'large'] },
  summary: { type: 'string', description: 'One line in English, usable as a commit title' },
  plan: strings, criteria: { ...strings, description: 'What must be seen from outside when this is done, one per item' }
})
const verdictSchema = object({
  verdict: { type: 'string', enum: ['passed', 'failed', 'unverified'] },
  findings: { type: 'array', description: 'Defects only', items: object({
    defect: { type: 'string', description: 'What goes wrong and how to reproduce it, or why the code is wrong' },
    reach: { type: 'string', enum: ['everyday', 'unusual'], description: 'everyday: a person doing what the request describes, or another common task, will run into it. unusual: it needs a particular combination of steps, data or timing' },
    harm: { type: 'string', enum: ['serious', 'minor'], description: 'serious: loses or mixes up data, crashes, blocks a task with no way out, or weakens tests. minor: anything the person can notice and undo in a moment' }
  }) },
  nearby: { ...strings, description: 'Problems worth knowing that are not a reason to reject: they were there before, or the request does not cover them' },
  criteria: { type: 'array', description: 'One answer for each acceptance criterion, all of them', items: object({
    id: { type: 'string', description: 'Its number, like AC-1' },
    result: { type: 'string', enum: ['met', 'not_met', 'not_seen'], description: 'not_seen: you could not find out. Never guess' },
    evidence: { type: 'string', description: 'What you saw or read that shows it, or why you could not' }
  }) },
  evidence: { ...strings, description: 'What else was done and what was seen or read' }
})
const changeSchema = object({
  message: { type: 'string', description: 'Body of the commit message in English: two or three plain sentences on what changed and why, true on their own' },
  doubts: { ...strings, description: 'What the reviewer or the tester should look at with care' }
})
const setupSchema = object({
  summary: { type: 'string', description: 'For the person, in one or two plain sentences: what kind of project it is, and how it will be tested and used' },
  missing: { ...strings, description: 'What only the person can decide or provide, or what QA will not be able to see. Short, plain sentences; empty if nothing' },
  stop: { type: 'string', description: 'Empty, unless no configuration can work: DeadFlow has no way to use this kind of result, or the project itself is broken. Then, why, in plain words' }
})
type Finding = { defect: string, reach: 'everyday' | 'unusual', harm: 'serious' | 'minor' }
type Answered = { id: string, result: 'met' | 'not_met' | 'not_seen', evidence: string }
export type Answer = { verdict: Verdict['verdict'], findings: Finding[], nearby: string[], criteria: Answered[], evidence: string[] }
const blocks = (f: Finding) => f.reach === 'everyday' || f.harm === 'serious'
/**
 * A careful reader always finds one more rare case, so the participant describes each defect and this rule decides.
 * What is both unusual and minor does not cost a round: it reaches the person with the approval.
 * A pass also needs its criteria: none answered as not met and, for whoever has to see them all, none left unseen.
 */
export function judge(a: Answer, criteria: string[], seesAll: boolean): Verdict {
  const answered = named(criteria).map(({ id }): Answered => {
    const given = a.criteria.filter(c => c.id.trim() === id)
    return given.find(c => c.result === 'not_met') ?? given.find(c => c.result === 'not_seen') ?? given[0] ?? { id, result: 'not_seen', evidence: 'it was left without an answer' }
  })
  const onlyRare = a.verdict === 'failed' && a.findings.length > 0 && !a.findings.some(blocks)
  const passes = onlyRare || a.verdict === 'passed' && !a.findings.some(blocks)
  const verdict = !passes ? a.verdict === 'passed' ? 'failed' : a.verdict
    : answered.some(c => c.result === 'not_met') ? 'failed'
    : seesAll && answered.some(c => c.result === 'not_seen') ? 'unverified' : 'passed'
  return { verdict, report: report(a, answered) }
}
const report = (a: Answer, criteria: Answered[]) => [...[...a.findings].sort((x, y) => Number(blocks(y)) - Number(blocks(x)))
  .map(f => `${blocks(f) ? 'FINDING' : 'NEARBY'}: (${f.reach}, ${f.harm}) ${f.defect}`),
  ...(['not_met', 'not_seen'] as const).flatMap(r => criteria.filter(c => c.result === r).map(line)), ...a.nearby.map(x => 'NEARBY: ' + x),
  ...criteria.filter(c => c.result === 'met').map(line), ...a.evidence.map(e => 'SEEN: ' + e)]
  // One line each: whoever gathers them later reads the log by lines.
  .map(l => l.replace(/\s*\n\s*/g, ' ')).join('\n')
const line = (c: Answered) => `${c.result.replace('_', ' ').toUpperCase()}: ${c.id.trim()}: ${c.evidence}`
const list = (items: string[]) => items.map(i => '- ' + i).join('\n')
const asked = (c: Context) => `The person asked for this, verbatim:\n<request>\n${c.run.request}\n</request>\n` +
  c.returned.map(r => `Later they tried a version and sent it back saying:\n<request>\n${r}\n</request>\n`).join('')

const audience = { 'mac-app': 'a person using the app', 'ios-app': 'a person using the app', web: 'a person using the website', api: 'a client of the service', build: 'a person using the result' }
const project = (c: Context) => `The project is ${c.project.about}${c.project.read.length ? ` Read ${c.project.read.join(', ')} first.` : ''}\n`

export default {
  names: { analysis: 'claude', development: 'claude', review: 'codex', qa: 'codex' },

  async analyze(c) {
    const r = await claude({ cwd: c.repo, write: false, maxTurns: 40, minutes: 10, signal: c.signal, schema: analysisSchema, prompt:
      asked(c) + project(c) + `Find out what is behind the request and answer with its type, its size, a short plan for the developer and the criteria for accepting it.
"small" means one developer can do it in one sitting without design decisions. The plan names causes and places in the code, not patches.
Criteria describe behavior visible from outside, to ${audience[c.project.qa.kind]}, only what the request needs but covering all of its words.
The tester will not see the code or the plan, and works in these conditions, so each criterion must be something they can bring about:\n<conditions>\n${c.project.qa.guide}\n</conditions>` })
    await c.note(r.spent)
    const analysis = r.data as Analysis
    // Without them every check would pass over nothing.
    if (!analysis.criteria.length) throw Error('the analysis ended without acceptance criteria')
    return analysis
  },

  async develop(c, a, feedback) {
    const r = await claude({ cwd: c.repo, write: true, maxTurns: 100, minutes: 20, signal: c.signal, schema: changeSchema, prompt:
      asked(c) + project(c) + `An earlier analysis of the code, which may be wrong:\n${a.summary}\nPlan:\n${list(a.plan)}\nAcceptance criteria:\n${numbered(a.criteria)}\n
Make the smallest change that solves the request and nothing around it, in the style of the code around it, with an automated test when the behavior can be tested automatically.
Do not weaken existing tests. You cannot compile: read the declarations you use. Tests, a review and usually a tester come afterwards.
${feedback && `\nThe current files already hold an earlier attempt, which was rejected. Fix the cause:\n<report>\n${feedback}\n</report>\n`}` })
    const { message, doubts } = r.data as { message: string, doubts: string[] }
    await c.note(r.spent + (r.denied.length ? `; refused: ${r.denied.join(', ')}` : '') + doubts.map(d => '\nDOUBT: ' + d).join(''))
    return message
  },

  verify: runTests,

  async review(c, a, commit) {
    const r = await codex<Answer>({ cwd: c.repo, access: 'read', save: join(c.out, `review-${commit.slice(0, 8)}`), minutes: 10,
      signal: c.signal, schema: verdictSchema, prompt:
      asked(c) + project(c) + `Another developer answered it with the commit ${commit}. Review it: git diff ${c.run.base} ${commit}
Read the surrounding code. Stay inside this folder. The automated tests are run apart; you cannot run anything that writes.
Look for: the request not solved in some path, behavior broken elsewhere, state kept too long or shared where it should not be, tests weakened or that prove nothing.
These criteria were settled for the request; what follows from them is intended:\n${numbered(a.criteria)}
Answer for each one in "criteria": "met" if the code you read makes it true, "not_met" if some path breaks it, "not_seen" if reading cannot tell, which is not a reason to reject.\n
${c.weaker && `An automatic comparison with ${c.run.base} found existing tests that may prove less than before:\n${c.weaker}
It counts and can be wrong. Look at each one: if the change does not justify it, tests were weakened. Say in "evidence" what you concluded about each.\n
`}"failed" needs at least one defect of these, with the path that triggers it:
- the request's own scenario still fails, or a criterion is not met;
- something that worked in ${c.run.base} no longer can be done, loses data, crashes, or shows the state of one thing in another;
- tests were weakened.
Everything else worth knowing goes in "nearby", with its path: side effects of doing what was asked that leave an obvious way out, what already behaved that way,
costs you did not measure. The person reads "nearby" before approving, so nothing there is lost; rejecting for it makes a small change grow.
Be honest about reach and harm: a rare, minor defect will be shown to the person instead of sent back.
"unverified" means you could not review it.` })
    await c.note(r.spent)
    // Only reads: what it cannot tell is QA's to see, or the person's where there is no QA.
    return judge(r.answer, a.criteria, false)
  },

  async qa(c, a, commit) {
    const result = await withBench(c, commit, async bench => {
      const r = await codex<Answer>({ cwd: bench.cwd, access: bench.servers, save: join(c.out, `qa-${commit.slice(0, 8)}`), minutes: 15,
        signal: c.signal, schema: verdictSchema, prompt:
        asked(c) + `You are the tester. The project is ${c.project.about}
A new build is running or ready to open; you have not seen its code. Find out, by using it, whether the request is solved.
Acceptance criteria:\n${numbered(a.criteria)}\n
${bench.instructions}
What the project says about testing it:\n<guide>\n${c.project.qa.guide}\n</guide>
Reproduce the request's own scenario first and watch the state before and after. Then try each criterion and one or two nearby paths a person would take.
Answer for each criterion in "criteria": "met" only if you saw it working in this build, with what you saw; "not_met" if you saw it fail; "not_seen" if you could not bring it about.
${c.earlier && `This is what testers of earlier versions reported:\n<earlier>\n${c.earlier}\n</earlier>
Before anything new, repeat on this build the steps of every FINDING and NOT MET, and then what a NOT SEEN or a NEARBY left unexplained or "Not verified" and you can bring about, waiting longer if it was a matter of time.
Say in "evidence", starting with "Again:", what each one does now. One that still happens is judged like anything else you see. If you could not repeat a FINDING or a NOT MET, answer "unverified".
`}The criteria may have missed something. Go back to the person's own words, look for what they would expect that no criterion says, and try it too, with as much data as a real person would have.
The person's scenario is the limit: a problem outside it, which they did not mention and this build did not clearly cause, goes in "nearby" and is not a reason to reject.
"failed" needs something inside it that you saw go wrong. "passed" needs every criterion seen working. If you could not see one of them, answer "unverified": never guess.
Some of the person's words may be out of your reach even with every criterion seen: the code and its automated tests, which the reviewer checks, or a cause that does not produce the failure here.
Say so in "nearby", starting with "Not verified:", what you tried and what happened instead. The person reads it before approving; that alone is not "unverified".` })
      await c.note(r.spent)
      const doubt = bench.doubt(r.calls)
      return doubt ? { verdict: 'unverified' as const, report: `${doubt}. It had answered ${r.answer.verdict}.\n${report(r.answer, [])}` } : judge(r.answer, a.criteria, true)
    })
    return typeof result === 'string' ? { verdict: 'failed', report: 'FINDING: ' + result } : result
  },

  async configure(folder, fixed, problem, signal) {
    const r = await claude({ cwd: folder, write: true, maxTurns: 80, minutes: 15, signal, schema: setupSchema, prompt:
      `DeadFlow takes requests for changes on a project through development, tests, review and QA. It needs a .deadflow/ folder that says how this project is tested and used.
Write it. This is its documentation:\n<documentation>\n${readFileSync(join(import.meta.dirname, '../docs/configuration.md'), 'utf8')}\n</documentation>\n
Read first how the project is built and tested: its README, instructions for contributors, CI, scripts and package files. Then write .deadflow/flow.json, the guide for the tester and what they need.
- Write only inside .deadflow/; anything else you change is thrown away. Your own scripts and Dockerfiles go there too, with paths from the root of the repository, such as ".deadflow/check".
- "flows" is exactly ${JSON.stringify(fixed.flows)} and "delivery" exactly ${JSON.stringify(fixed.delivery)}.
- Do not declare a program in "qa.tool". If the result is not an app for macOS or iOS, a website or a service, write nothing and explain it in "stop".
- Reuse the project's own commands and versions. Run all the tests that can run there, and never skip one to make it pass: if some need what is not available, leave them out and say so in "missing".
- Scripts start with #!, and are made executable for you. They run with only the tools of macOS, Xcode, Homebrew and Node.
- Only committed files are there: no node_modules, no .env, no secrets. Do not look for credentials. Invent harmless values for the variables the project requires.
- In Compose files, services use only images, builds, environment, health checks, networks, profiles and named volumes. No ports, no folders of the Mac, no privileges. Install dependencies while building the image, because the network is closed afterwards.
  Prepare the data the app needs to be used, such as migrations and a user to sign in with, and tell the tester in the guide.
- Write in English, briefly.
It will be tried right after you finish: the tests run and what QA uses is packaged or started. You will get the errors.
${problem && `\nThis was tried with the files that are there now and did not work. Fix the cause:\n<report>\n${problem}\n</report>
If the cause is in the project and not in .deadflow/, for example a test of its own that fails, do not hide it: explain it in "stop".\n`}` })
    return r.data as Setup
  },
  refuses,
  tryOut
} satisfies Parts
