// What reviewers and testers left written along the run, taken from its log.
import { answers, seen } from './criteria.ts'

export type Event = { at_ms: number, agent_n: number, stage: string, kind: string, commit: string, note: string }

const verdicts = (all: Event[]) => all.filter(e => e.kind === 'review.verdict' || e.kind === 'qa.verdict')
// The note is the verdict, a colon and the report, whose first line can already be a notice.
const lines = (e: Event, ...starts: string[]) => e.note.replace(/^\w+: /, '').split('\n').filter(l => starts.some(s => l.startsWith(s + ': ')))

/**
 * What nobody rejected for but the person should know before deciding. A later version does not answer
 * what was noticed in an earlier one, so those stay, saying where they come from. First, what no check can vouch for:
 * criteria nobody saw met and existing tests that say less than before.
 */
export function notices(all: Event[], head: string): string {
  const found = verdicts(all).flatMap(e => lines(e, 'NEARBY', ...(e.note.startsWith('unverified') ? ['FINDING'] : []))
    .map(line => ({ line, from: e.commit === head ? '' : `EARLIER VERSION ${e.commit.slice(0, 8)}, ${e.stage}: ` })))
  const current = new Set(found.filter(f => !f.from).map(f => f.line))
  const unseen = answers(all, head).filter(c => !seen(c)).map(c => `NOBODY SAW IT MET: ${c.line}`)
  const weaker = all.find(e => e.kind === 'tests.weakened' && e.commit === head)?.note.split('\n') ?? []
  return [...new Set([...unseen, ...weaker, ...current, ...found.filter(f => f.from && !current.has(f.line)).map(f => f.from + f.line)])].join('\n')
}

/** What the same check already reported in this run, so it can be tried again. */
export const reported = (all: Event[], stage: string): string => verdicts(all).filter(e => e.stage === stage)
  .map(e => [`Version ${e.commit.slice(0, 8)}, ${e.note.split(':')[0]}`, ...lines(e, 'FINDING', 'NOT MET', 'NOT SEEN', 'NEARBY')]).filter(l => l.length > 1).flat().join('\n')
