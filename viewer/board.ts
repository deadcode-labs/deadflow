// Turns a run's log into what the page shows: one lane per version and one cell per stage. It reads and decides nothing.
import { answers, type Result } from '../agents/criteria.ts'
import { notices, type Event } from '../agents/notices.ts'

export type Status = 'pending' | 'running' | 'interrupted' | 'passed' | 'failed' | 'unverified' | 'waiting' | 'approved' | 'returned' | 'delivered'
export type Item = { kind: 'finding' | 'nearby' | 'not met' | 'not seen' | 'met' | 'seen' | 'weaker' | 'nobody' | 'text', about?: string, text: string }
export type Cell = { stage: string, status: Status, from?: number, to?: number, items: Item[], output?: string, doubts: string[], usage?: string }
export type Lane = { version: number, commit?: string, columns: Cell[][], back?: { by: string[], column: number }, criteria: { id: string, text: string, review?: Result, qa?: Result }[] }
export type Board = { analysis: Cell & { type?: string, size?: string, summary?: string }, lanes: Lane[], exhausted?: string }

const kinds: Record<string, Item['kind']> = {
  FINDING: 'finding', NEARBY: 'nearby', 'NOT MET': 'not met', 'NOT SEEN': 'not seen', MET: 'met', SEEN: 'seen', 'WEAKER TESTS': 'weaker', 'NOBODY SAW IT MET': 'nobody'
}
/** One item per line, as docs/events.md describes them. A line without a known prefix is kept as text. */
export function items(note: string): Item[] {
  return note.split('\n').filter(l => l.trim()).map(line => {
    const { earlier, prefix, about, text } = line.match(
      /^(?:EARLIER VERSION (?<earlier>\w+, \w+): )?(?<prefix>FINDING|NEARBY|NOT MET|NOT SEEN|MET|SEEN|WEAKER TESTS|NOBODY SAW IT MET): (?:\((?<about>\w+, \w+)\) |(?<about>AC-\d+): )?(?<text>.*)$/)?.groups ?? {}
    if (!prefix) return { kind: 'text', text: line }
    const label = [earlier && `version ${earlier}`, about].filter(Boolean).join('; ')
    return { kind: kinds[prefix], ...(label ? { about: label } : {}), text }
  })
}
const report = (note: string) => items(note.replace(/^\w+: /, ''))

/** What an agent wrote when its turn ended: what it used, and its doubts. */
function turn(e?: Event) {
  const [usage, ...rest] = e?.note.split('\n') ?? []
  return { usage: usage || undefined, doubts: rest.filter(l => l.startsWith('DOUBT: ')).map(l => l.slice(7)) }
}

/** `alive` says whether an engine is working on it: the log alone cannot tell a stage that runs from one that was cut. */
export function board(all: Event[], alive: boolean, groups: string[][]): Board {
  const open: Status = alive ? 'running' : 'interrupted'
  const last = (from: number, fits: (e: Event) => boolean) => all.findLastIndex((e, i) => i >= from && fits(e))
  const at = (i: number) => i < 0 ? undefined : all[i]

  const began = last(0, e => e.kind === 'stage.started' && e.stage === 'analysis'), analyzed = at(last(0, e => e.kind === 'analysis.done'))
  const [, type, size, summary] = analyzed?.note.match(/^(\w+), (\w+): ([^]*)$/) ?? []
  const analysis: Board['analysis'] = {
    stage: 'analysis', status: analyzed ? 'passed' : began < 0 ? 'pending' : open, from: at(began)?.at_ms, to: analyzed?.at_ms,
    items: [], ...turn(at(last(0, e => e.kind === 'progress' && e.stage === 'analysis'))), type, size, summary
  }

  const commits = all.flatMap((e, i) => e.kind === 'commit' ? [i] : [])
  // A version exists from the moment someone starts writing it.
  const writing = last((commits.at(-1) ?? -1) + 1, e => e.kind === 'stage.started' && e.stage === 'development') >= 0
  const lanes = Array.from({ length: commits.length + (writing ? 1 : 0) }, (_, n): Lane => {
    const done = commits[n] as number | undefined, commit = done === undefined ? undefined : all[done].commit
    const after = (commits[n - 1] ?? -1) + 1, inside = (i: number) => done === undefined || i < done
    const start = all.findLastIndex((e, i) => i >= after && inside(i) && e.kind === 'stage.started' && e.stage === 'development')
    const wrote = all.findLastIndex((e, i) => i >= after && inside(i) && e.kind === 'progress' && e.stage === 'development')
    const development: Cell = {
      stage: 'development', status: commit ? 'passed' : open, from: at(start)?.at_ms, to: done === undefined ? undefined : all[done].at_ms,
      items: done === undefined ? [] : [{ kind: 'text', text: all[done].note }], ...turn(at(wrote > start ? wrote : -1))
    }
    const mine = (kind: string, from = 0) => commit ? last(from, e => e.kind === kind && e.commit === commit) : -1
    const check = (stage: string): Cell => {
      const start = commit ? last(0, e => e.kind === 'stage.started' && e.stage === stage && e.commit === commit) : -1
      // Only what came after the last start counts: a check that was cut, or could not tell, runs again on the same version.
      const verdict = at(mine(`${stage}.verdict`, start + 1))
      const result = at(last(start + 1, e => !!commit && e.commit === commit && [`${stage}.passed`, `${stage}.failed`, `${stage}.unverified`].includes(e.kind)))
      const said = result?.kind.split('.')[1] ?? verdict?.note.match(/^(passed|failed|unverified): /)?.[1]
      const weaker = stage === 'tests' ? at(mine('tests.weakened')) : undefined
      const used = start < 0 ? -1 : all.findIndex((e, i) => i > start && e.kind === 'progress' && e.stage === stage)
      return {
        stage, status: (said as Status) ?? (start < 0 ? 'pending' : open), from: at(start)?.at_ms, to: (verdict ?? result)?.at_ms,
        items: [...(weaker ? items(weaker.note) : []), ...(verdict ? report(verdict.note) : [])],
        ...(stage === 'tests' && result?.note ? { output: result.note } : {}), ...turn(at(used))
      }
    }
    const asked = at(mine('approval.requested')), approved = at(mine('decision.approved')), returned = at(mine('decision.returned'))
    const approval: Cell = {
      stage: 'approval', status: approved ? 'approved' : returned ? 'returned' : asked ? 'waiting' : 'pending', from: asked?.at_ms, to: (approved ?? returned)?.at_ms, doubts: [],
      // Runs from before the log carried them still have their notices in the verdicts.
      items: [...(returned ? [{ kind: 'text' as const, text: returned.note }] : []), ...(asked ? items(asked.note || notices(all.slice(0, mine('approval.requested')), commit!)) : [])]
    }
    const integrated = at(mine('integrated')), delivered = at(mine('merged')) ?? at(mine('pull_request.opened'))
    const delivery: Cell = {
      stage: 'delivery', status: delivered ? 'delivered' : integrated ? open : 'pending', from: integrated?.at_ms, to: delivered?.at_ms,
      items: delivered ? [{ kind: 'text', text: delivered.note }] : [], doubts: []
    }
    const columns = [[development], ...groups.map(g => g.map(check)), [approval], [delivery]]
    const back = columns.findIndex(c => c.some(x => ['failed', 'returned'].includes(x.status)))
    return {
      version: n + 1, commit, columns,
      ...(back >= 0 ? { back: { column: back, by: columns[back].filter(x => ['failed', 'returned'].includes(x.status)).map(x => x.stage) } } : {}),
      criteria: answers(all, commit ?? '-').map(({ id, line, review, qa }) => ({ id, text: line.slice(id.length + 2), review, qa }))
    }
  })
  const exhausted = at(last(0, e => e.kind === 'rounds.exhausted'))?.note
  return { analysis, lanes, ...(exhausted ? { exhausted } : {}) }
}
