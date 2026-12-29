// For QA: writes sample runs as docs/events.md describes them, and opens `deadflow view` to the container's network.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, openSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'

const runs = process.env.DEADFLOW_RUNS, MINUTE = 60_000
const git = (repo, ...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Sample', '-c', 'user.email=sample@example.invalid', ...args], { encoding: 'utf8' }).trim()

function project(name) {
  const repo = join('/data', name)
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'list.js'), 'export function list(items) {\n  return items\n}\n')
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'Base')
  return repo
}
const shop = project('shop'), notes = project('notes')
const flows = { bug: ['tests', 'review', 'qa', 'approval'], feature: ['tests', ['review', 'qa'], 'approval'], task: ['tests', 'review', 'approval'] }

/** `ago` is when its last event happened, in minutes. `tell` writes the log with what it is given. */
function run(id, repo, { request, type, summary, criteria, ago, about, delivery = 'merge' }, tell) {
  const dir = join(runs, id), base = git(repo, 'rev-parse', 'main'), all = []
  mkdirSync(dir, { recursive: true })
  const add = (stage, by, kind, commit = '', note = '') => all.push({ stage, by, kind, commit, note })
  let versions = 0
  git(repo, 'checkout', '-q', '-b', `deadflow/${id}`, 'main')
  const t = {
    add,
    develop(note, doubt) {
      versions++
      add('development', 'claude', 'stage.started', '', `attempt ${versions}`)
      add('development', 'claude', 'progress', '', `sample-model: 12 turns, 40 s, 21000 new + 64000 cached in, 3100 out${doubt ? `\nDOUBT: ${doubt}` : ''}`)
      writeFileSync(join(repo, 'list.js'), `export function list(items) {\n  // ${summary}, version ${versions}\n  return items.length ? items : ['Nothing here yet']\n}\n`)
      git(repo, 'add', '-A'); git(repo, 'commit', '-qm', note)
      const commit = git(repo, 'rev-parse', 'HEAD')
      add('development', 'claude', 'commit', commit, note)
      return commit
    },
    tests(commit, note, passed = true) {
      add('tests', 'flow', 'stage.started', commit)
      add('tests', 'flow', passed ? 'tests.passed' : 'tests.failed', commit, note)
    },
    check(stage, commit, verdict, report) {
      add(stage, 'codex', 'stage.started', commit)
      add(stage, 'codex', 'progress', '','sample-model: 39 s, 35000 new + 130000 cached in, 1400 out, 6 tool calls')
      add(stage, 'codex', `${stage}.verdict`, commit, `${verdict}: ${report}`)
      add(stage, 'flow', `${stage}.${verdict}`, commit)
    }
  }
  add('run', 'engine', 'run.created')
  add('analysis', 'claude', 'stage.started')
  add('analysis', 'claude', 'progress', '', 'sample-model: 5 turns, 30 s, 9000 new + 20000 cached in, 900 out')
  add('analysis', 'flow', 'criteria.frozen', '', ['0'.repeat(64), ...criteria.map((c, i) => `AC-${i + 1}: ${c}`)].join('\n'))
  add('analysis', 'claude', 'analysis.done', '', `${type}, small: ${summary}`)
  add('analysis', 'flow', 'flow.required', '', flows[type].flat().filter(s => s !== 'approval').join())
  tell(t)
  git(repo, 'checkout', '-q', 'main')
  const end = Date.now() - ago * MINUTE
  writeFileSync(join(dir, 'events.jsonl'), all.map((e, i) => JSON.stringify({ seq: i + 1, at_ms: end - (all.length - 1 - i) * 35_000, run: id, attempt: 1,
    agent_n: ['engine', 'person'].includes(e.by) ? 0 : i, ...e }) + '\n').join(''))
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ id, request, source: repo, base, branch: 'main', flow: { about, read: [], flows, delivery } }))
}
const ofShop = 'Shop, a sample store.', ofNotes = 'Notes: a sample app.'

run('rwaiting', shop, { request: 'When the list is empty the page is blank. Say something.', type: 'bug', summary: 'Show a message in the empty list', ago: 12, about: ofShop,
  criteria: ['an empty list shows a message', 'a list with items stays as it was', 'the message can be translated'] }, t => {
  const one = t.develop('Adds the message.')
  t.tests(one, '24 tests passed')
  t.check('review', one, 'passed', 'MET: AC-1: read in `list.js`\nMET: AC-2: read\nNEARBY: (unusual, minor) a very long name is cut')
  t.check('qa', one, 'failed', 'FINDING: (everyday, serious) the message stays after adding an item\nNOT MET: AC-2: the item is not shown\nMET: AC-1: seen')
  const two = t.develop('Hides the message when there are items.', 'whether the text should mention how to add one')
  t.add('tests', 'flow', 'tests.weakened', two, 'WEAKER TESTS: list.test.js: 1 fewer assertion')
  t.tests(two, '25 tests passed')
  t.check('review', two, 'passed', 'NOT SEEN: AC-3: there are no translations\nMET: AC-1: read\nMET: AC-2: read')
  t.check('qa', two, 'passed', 'MET: AC-1: opened an empty list\nMET: AC-2: added two items\nSEEN: the list after reloading')
  t.add('approval', 'flow', 'approval.requested', two, `NOBODY SAW IT MET: AC-3: the message can be translated\nWEAKER TESTS: list.test.js: 1 fewer assertion\nEARLIER VERSION ${one.slice(0, 8)}, review: NEARBY: (unusual, minor) a very long name is cut`)
})
run('rtask', notes, { request: 'Rename the helper of the list.', type: 'task', summary: 'Rename the list helper', ago: 50, about: ofNotes, criteria: ['nothing changes for the person'],
  delivery: { kind: 'pull-request', repository: 'example/notes' } }, t => {
  const one = t.develop('Renames it.')
  t.tests(one, '8 tests passed')
  t.check('review', one, 'passed', 'MET: AC-1: read')
  t.add('approval', 'flow', 'approval.requested', one)
})
run('rworking', shop, { request: 'Let me sort the list by price.', type: 'feature', summary: 'Sort the list by price', ago: 1, about: ofShop, criteria: ['the list can be sorted by price'] }, t => {
  const one = t.develop('Adds the order.')
  t.add('tests', 'flow', 'stage.started', one)
})
run('rstopped', notes, { request: 'Search does not find accents.', type: 'bug', summary: 'Find words with accents', ago: 180, about: ofNotes, criteria: ['"cafe" finds "café"'] }, t => {
  const one = t.develop('Ignores accents.')
  t.tests(one, '9 tests passed')
  t.check('review', one, 'passed', 'MET: AC-1: read')
  t.check('qa', one, 'unverified', 'NOT SEEN: AC-1: the search did not open')
  t.add('run', 'flow', 'error', '', 'Error: nobody could verify this commit; resume to try again')
  t.add('run', 'engine', 'attempt.failed', '', 'the agent stopped without finishing')
})
run('rdone', shop, { request: 'Show the total of the cart.', type: 'feature', summary: 'Show the total of the cart', ago: 1500, about: ofShop, criteria: ['the cart shows its total'] }, t => {
  const one = t.develop('Adds the total.')
  t.tests(one, '22 tests passed')
  t.check('review', one, 'passed', 'MET: AC-1: read')
  t.check('qa', one, 'passed', 'MET: AC-1: added three items')
  t.add('approval', 'flow', 'approval.requested', one)
  t.add('approval', 'person', 'decision.approved', one)
  t.add('integration', 'flow', 'integrated', one)
  t.add('integration', 'flow', 'merged', one, 'the branch deadflow/rdone')
  t.add('run', 'engine', 'run.finished')
})
run('rgaveup', notes, { request: 'Make opening a note instant.', type: 'bug', summary: 'Open notes faster', ago: 3000, about: ofNotes, criteria: ['a note opens at once'] }, t => {
  let last
  for (const n of [1, 2, 3]) t.tests(last = t.develop(`Try ${n}.`), `1 of 9 tests failed: opening took ${900 - n * 100} ms`, false)
  t.add('development', 'flow', 'rounds.exhausted', last, '3 rounds and 3 commits without passing; a person has to look')
  t.add('run', 'engine', 'run.finished')
})
run('rcancelled', shop, { request: 'Change the colour of the button.', type: 'task', summary: 'Change the colour of the button', ago: 4500, about: ofShop, criteria: ['the button is green'] }, t => {
  t.develop('Makes it green.')
  t.add('run', 'engine', 'run.cancelled')
})

// An engine counts as alive while a program called "deadflow" has the log open.
spawn('deadflow', ['infinity'], { stdio: [openSync(join(runs, 'rworking/events.jsonl'), 'r'), 'ignore', 'inherit'] })

// The page answers only its own computer, so what arrives from outside is passed on from here.
const view = spawn(process.execPath, [join(import.meta.dirname, '../agents/cli.ts'), 'view'], { stdio: ['ignore', 'pipe', 'inherit'] })
let said = '', open = false
view.stdout.setEncoding('utf8').on('data', text => {
  process.stdout.write(text)
  said += text
  const port = said.match(/http:\/\/127\.0\.0\.1:(\d+)\//)?.[1]
  if (!port || open) return
  open = true
  createServer(a => {
    const b = connect(Number(port), '127.0.0.1')
    for (const [x, y] of [[a, b], [b, a]]) { x.on('error', () => y.destroy()); x.pipe(y) }
  }).listen(8080, '0.0.0.0')
})
view.on('close', code => process.exit(code ?? 1))
process.on('SIGTERM', () => process.exit(0))
