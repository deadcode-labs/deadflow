// Draws what the server read from the logs. Every text goes in as text, never as HTML: models wrote most of it.
const $ = id => document.getElementById(id)
function el(tag, props = {}, ...children) {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) if (v !== undefined && v !== false) k.startsWith('on') ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v === true ? '' : v)
  e.append(...children.flat().filter(c => c !== undefined && c !== false && c !== ''))
  return e
}
const names = { analysis: 'Analysis', development: 'Development', tests: 'Tests', review: 'Review', qa: 'QA', approval: 'Your decision', delivery: 'Delivery' }
const states = { working: 'Working', waiting_for_person: 'Waits for you', done: 'Delivered', gave_up: 'Gave up', cancelled: 'Cancelled', stopped: 'Stopped' }
const statuses = { pending: 'Not yet', running: 'Working', interrupted: 'Cut short', passed: 'Passed', failed: 'Failed', unverified: 'Unsure',
  waiting: 'Waits for you', approved: 'Approved', returned: 'Sent back', delivered: 'Delivered' }
const kinds = { finding: 'Defect', nearby: 'Also noticed', 'not met': 'Not met', 'not seen': 'Not seen', met: 'Met', seen: 'Checked', weaker: 'Weaker tests', nobody: 'Nobody saw it met' }
const told = c => c.stage === 'development' && c.status === 'passed' ? 'Written' : c.stage === 'analysis' && c.status === 'passed' ? 'Done' : statuses[c.status]

function lasted(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : s < 86400 ? `${Math.floor(s / 3600)} h ${Math.floor(s % 3600 / 60)} min` : `${Math.floor(s / 86400)} d ${Math.floor(s % 86400 / 3600)} h`
}
/** How long a stage took, or has been going. Those that go on are updated every second. */
const time = c => !c.from ? undefined : c.to ? el('small', {}, lasted(c.to - c.from)) : ['running', 'waiting'].includes(c.status) ? el('small', { 'data-since': c.from }, lasted(Date.now() - c.from)) : undefined
setInterval(() => { for (const e of document.querySelectorAll('[data-since]')) e.textContent = lasted(Date.now() - e.dataset.since) }, 1000)

/** Code between backticks, and links to files of this computer as their name: a page cannot open them. */
function rich(text) {
  return text.split(/(`[^`]+`|\[[^\]]+\]\([^)\s]+\))/).map(part => {
    if (/^`[^`]+`$/.test(part)) return el('code', {}, part.slice(1, -1))
    const [, name, to] = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/) ?? []
    return name ? el('code', { title: to }, name + (to.match(/:\d+$/)?.[0] ?? '')) : part
  })
}
const link = text => /^https:\/\/github\.com\/[\w./-]+$/.test(text) ? el('a', { href: text, target: '_blank', rel: 'noreferrer' }, text) : undefined
const list = found => el('ul', { class: 'items' }, found.map(i => el('li', { class: i.kind.replace(' ', '-') },
  kinds[i.kind] && el('b', {}, kinds[i.kind] + (i.about ? ` (${i.about})` : '')), link(i.text) ?? rich(i.text))))

/** Redraws a part only when what it shows changed, so an open detail or a selection is not lost. */
const shown = {}
function draw(id, data, build) {
  const key = JSON.stringify(data)
  if (shown[id] === key) return
  shown[id] = key
  const focus = document.activeElement?.dataset?.key
  $(id).replaceChildren(...[build()].flat().filter(Boolean))
  if (focus) $(id).querySelector(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true })
}

let chosen = location.hash.slice(1), picked, runs = [], run
const diffs = new Map()
async function get(path) {
  const r = await fetch(path), body = await r.json()
  if (!r.ok) throw Object.assign(Error(body.error), { answered: true })
  return body
}

const day = at => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
function drawRuns() {
  const waiting = runs.filter(r => r.state === 'waiting_for_person'), rest = runs.filter(r => r.state !== 'waiting_for_person')
  const one = r => el('button', { class: `run ${r.state}`, 'data-key': r.id, 'aria-current': String(r.id === chosen), onclick: () => choose(r.id) },
    el('b', {}, r.summary || r.request),
    el('small', { class: 'tone' }, states[r.state] + (r.state === 'working' && r.stage ? `: ${names[r.stage] ?? r.stage}` : '')),
    el('small', {}, [r.project, r.at && day(r.at)].filter(Boolean).join(', ')))
  // Nothing else tells the person that a run waits for them, so those go first.
  draw('runs', [runs, chosen], () => !runs.length ? el('p', { class: 'soft' }, 'No runs yet. Start one with ', el('code', {}, 'deadflow new REPO "REQUEST"'))
    : [waiting.length > 0 && el('h2', { class: 'waiting tone' }, `Waiting for you (${waiting.length})`), waiting.map(one), waiting.length > 0 && rest.length > 0 && el('h2', {}, 'The rest'), rest.map(one)].flat())
  drawTitle()
}
/** The tab says how many wait, so it can be seen without opening it. */
function drawTitle() {
  const waiting = runs.filter(r => r.state === 'waiting_for_person').length
  document.title = `${waiting ? `(${waiting}) ` : ''}${run ? `${states[run.state]}: ${run.board.analysis.summary || run.request}`.slice(0, 90) : 'DeadFlow'}`
}

const command = text => el('div', { class: 'command' }, el('code', {}, text), el('button', { onclick: async e => {
  const button = e.currentTarget
  // A browser can refuse the clipboard: then the command is left selected.
  try { await navigator.clipboard.writeText(text); button.textContent = 'Copied' }
  catch { getSelection().selectAllChildren(button.previousSibling); button.textContent = 'Selected, press ⌘C' }
  setTimeout(() => button.textContent = 'Copy', 3000)
} }, 'Copy'))

function drawNow() {
  const { id, state, approving, app, result, error, board } = run, asked = board.lanes.at(-1)?.columns.flat().find(c => c.stage === 'approval')?.from, stage = board.lanes.at(-1)?.columns.flat().filter(c => c.status === 'running').map(c => names[c.stage]).join(' and ')
  $('now').className = state
  draw('now', [id, state, approving, asked, app, result, error, stage], () => [
    el('strong', {}, state === 'working' ? `Working: ${stage || (board.analysis.status === 'passed' ? 'moving to the next stage' : 'Analysis')}` : states[state]),
    state === 'waiting_for_person' && [el('p', {}, `It passed every check${asked ? ` on ${day(asked)}` : ''}, and nothing is delivered until you answer. Approving ${approving}. Returning it sends it back to development with your reason. Answer in your terminal:`),
      app && command(`open '${app}'`), command(`deadflow approve ${id}`), command(`deadflow return ${id} "REASON"`)],
    state === 'stopped' && [error && el('p', {}, error), command(`deadflow resume ${id}`)],
    result && el('p', {}, result.split(/(https:\/\/github\.com\/[\w./-]+)/).map(t => link(t) ?? t))
  ].flat().filter(Boolean))
}

const key = (version, stage) => `${version}/${stage}`
function current() {
  const cells = [{ version: 0, cell: run.board.analysis }, ...run.board.lanes.flatMap(l => l.columns.flat().map(cell => ({ version: l.version, lane: l, cell })))]
  // Until someone chooses, the page follows the run: the last stage that has begun.
  return cells.find(c => key(c.version, c.cell.stage) === picked) ?? cells.findLast(c => c.cell.status !== 'pending') ?? cells[0]
}
function pick(to) { picked = to; drawRun() }

function drawBoard(now) {
  const { analysis, lanes } = run.board, columns = lanes[0]?.columns ?? []
  // Stages side by side share a column, so each one says its name.
  const shared = new Set(columns.filter(g => g.length > 1).flat().map(c => c.stage))
  const cell = (version, c) => el('button', { class: `cell ${c.status}`, 'data-key': key(version, c.stage), 'aria-pressed': String(now.version === version && now.cell.stage === c.stage), onclick: () => pick(key(version, c.stage)),
    'aria-label': `${names[c.stage]}${version ? `, version ${version}` : ''}: ${told(c)}` }, el('b', {}, shared.has(c.stage) ? `${names[c.stage]}: ${told(c).toLowerCase()}` : told(c)), time(c))
  draw('board', [run.board, now.version, now.cell.stage], () => {
    const grid = el('div', { class: 'lanes' })
    grid.style.setProperty('--columns', columns.length + 1)
    grid.append(el('span', { class: 'name' }), el('span', { class: 'name' }, 'Analysis'), ...columns.map(g => el('span', { class: 'name' }, g.map(c => names[c.stage]).join(' and '))))
    if (!lanes.length) grid.append(el('span', {}), el('div', { class: 'stop first' }, cell(0, analysis)))
    lanes.forEach((lane, i) => {
      // Each lane takes a row and what joins it to the next one takes another. The names are in the first.
      const row = [el('div', { class: 'version' }, `Version ${lane.version}`, lane.commit && el('code', {}, lane.commit.slice(0, 8))),
        i ? el('span', {}) : el('div', { class: 'stop first' }, cell(0, analysis)),
        // A version that was replaced will never get to the stages it is missing.
        ...lane.columns.map((g, n) => lanes[i + 1] && g.every(c => c.status === 'pending') ? undefined
          : el('div', { class: `stop${i && !n ? ' first' : ''}${g.some(c => c.status !== 'pending') ? ' reached' : ''}${lanes[i + 1] && lane.back?.column === n ? ' out' : ''}` }, g.map(c => cell(lane.version, c))))]
      row.forEach((e, n) => { if (e) { e.style.gridArea = `${2 * i + 2} / ${n + 1}`; grid.append(e) } })
      if (lane.back && lanes[i + 1]) {
        const track = el('div', { class: 'back' }, el('span', {}, `${lane.back.by.map(s => s === 'approval' ? 'You' : names[s]).join(' and ')} sent it back`))
        track.style.gridArea = `${2 * i + 3} / 3 / auto / ${lane.back.column + 4}`
        grid.append(track)
      } else if (lanes[i + 1]) {
        const gap = el('div', { class: 'gap' })
        gap.style.gridRow = 2 * i + 3
        grid.append(gap)
      }
    })
    return [grid, run.board.exhausted && el('p', { class: 'failed tone' }, run.board.exhausted)]
  })
}

function drawDiff(text) {
  return el('pre', { tabindex: 0 }, text.split('\n').map(l => el('span', { class: /^(diff --git|\+\+\+ |--- )/.test(l) ? 'file' : l.startsWith('@@') ? 'hunk' : l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : undefined }, l)))
}
async function openDiff(box, commit) {
  if (!box.open || box.childElementCount > 1) return
  const wait = el('p', { class: 'soft' }, 'Reading the change…')
  box.append(wait)
  try {
    const at = `/api/runs/${run.id}/diff/${commit}`
    if (!diffs.has(at)) diffs.set(at, (await get(at)).diff)
    wait.replaceWith(drawDiff(diffs.get(at)))
  } catch (e) { wait.textContent = `The change could not be read: ${e.message}` }
}
function drawCell({ version, lane, cell: c }) {
  draw('cell', [run.id, version, c, lane?.commit], () => {
    const main = c.items.filter(i => !['met', 'seen'].includes(i.kind)), seen = c.items.filter(i => ['met', 'seen'].includes(i.kind))
    const empty = !c.items.length && !c.output && !c.doubts.length && !c.summary
    return [
      el('h3', { class: `${c.status} tone` }, `${names[c.stage]}${version ? `, version ${version}` : ''}: ${told(c).toLowerCase()}`),
      c.summary && el('p', {}, `${c.summary}. Handled as a ${c.size} ${c.type}.`),
      empty && el('p', { class: 'soft' }, c.status === 'running' ? 'It reports when it finishes.' : c.status === 'pending' ? 'This version has not got here.' : c.stage === 'approval' ? 'Nothing left to know before deciding.' : 'It left nothing written.'),
      main.length > 0 && list(main),
      c.output && el('pre', { tabindex: 0 }, c.output),
      seen.length > 0 && el('details', { open: !main.length }, el('summary', {}, `What it checked (${seen.length})`), list(seen)),
      c.doubts.length > 0 && el('details', { open: true }, el('summary', {}, `Doubts it left (${c.doubts.length})`), list(c.doubts.map(text => ({ kind: 'text', text })))),
      lane?.commit && ['development', 'approval'].includes(c.stage) && el('details', { ontoggle: e => openDiff(e.currentTarget, lane.commit) }, el('summary', {}, 'The whole change up to this version')),
      c.usage && el('p', { class: 'soft' }, c.usage)
    ]
  })
}

function drawCriteria({ lane }) {
  // While a version is being written, what matters is what the one before got.
  const from = lane?.commit ? lane : run.board.lanes.findLast(l => l.commit), found = from?.criteria ?? run.criteria
  const said = (who, answer) => el('span', { class: (answer ?? 'pending').replace(' ', '-') }, `${who}: ${answer ?? 'no answer'}`)
  draw('criteria', [run.id, from?.version, found], () => [
    el('h3', {}, from ? `Criteria, version ${from.version}` : 'Criteria'),
    found.length ? el('ul', { class: 'items' }, found.map(c => el('li', {}, el('span', {}, `${c.id.slice(3)}. `, rich(c.text)), from && el('div', { class: 'said' }, said('Review', c.review), said('QA', c.qa)))))
      : el('p', { class: 'soft' }, run.board.analysis.status === 'passed' ? 'This run is from before criteria were kept in the log.' : 'The analysis writes them.')
  ])
}

function drawRun() {
  if (!run) return
  const now = current(), { analysis } = run.board
  drawTitle()
  draw('head', [run.id, run.request, analysis.summary, run.project], () => [el('h2', {}, analysis.summary || 'New request'),
    el('p', { class: 'soft' }, `${run.project ? `${run.project}, ` : ''}run ${run.id}${run.branch ? `, from ${run.branch}` : ''}`), run.request.length > 500 && analysis.summary ? el('details', {}, el('summary', {}, 'The request, as it was written'), el('p', { class: 'request' }, rich(run.request))) : el('p', { class: 'request' }, rich(run.request))])
  drawNow(); drawBoard(now); drawCell(now); drawCriteria(now)
  const open = $('log').querySelector('details')?.open
  draw('log', [run.id, run.log.length], () => el('details', { open }, el('summary', {}, `Everything that happened (${run.log.length})`),
    el('table', {}, run.log.map(e => el('tr', {}, el('td', {}, new Date(e.at).toLocaleTimeString()), el('td', {}, e.stage), el('td', {}, e.kind), el('td', {}, e.note.split('\n')[0].slice(0, 200)))))))
}

function choose(id) { if (id !== chosen) { chosen = id; picked = undefined; run = undefined; history.replaceState(null, '', `#${id}`); drawRuns(); refresh() } }
addEventListener('hashchange', () => choose(location.hash.slice(1)))

async function refresh() {
  try {
    if (!chosen && runs.length) { chosen = runs[0].id; drawRuns() }
    const id = chosen
    if (id) { const found = await get(`/api/runs/${id}`); if (id !== chosen) return; run = found; drawRun() }
    $('offline').hidden = true
  } catch (e) {
    // A link to a run that is gone goes to the newest one.
    if (e.answered && runs.length && !runs.some(r => r.id === chosen)) { chosen = ''; return refresh() }
    $('offline').hidden = !!e.answered
    if (!e.answered) return
    console.error(e)
  }
}
async function every(ms, task) { for (;;) { if (!document.hidden) await task(); await new Promise(r => setTimeout(r, ms)) } }
async function refreshRuns() { try { runs = await get('/api/runs'); drawRuns() } catch { $('offline').hidden = false } }
await refreshRuns()
every(5000, refreshRuns)
every(1500, refresh)
