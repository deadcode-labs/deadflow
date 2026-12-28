// What was settled to accept the work, and what each check answered about it.
import { createHash } from 'node:crypto'
import type { Event } from './notices.ts'

/** The order they were written in is their number for the whole run. */
export const named = (criteria: string[]) => criteria.map((text, i) => ({ id: `AC-${i + 1}`, text: text.replace(/\s*\n\s*/g, ' ') }))
export const list = (criteria: string[]) => named(criteria).map(c => `- ${c.id}: ${c.text}`).join('\n')

const hash = (file: string) => createHash('sha256').update(file).digest('hex')
/** What the log keeps of an analysis: the hash of its file and the criteria in it. */
export const freeze = (file: string, criteria: string[]) => [hash(file), ...named(criteria).map(c => `${c.id}: ${c.text}`)].join('\n')

const frozen = (all: Event[]) => all.findLast(e => e.kind === 'criteria.frozen')?.note.split('\n')
/** Runs from before criteria were frozen have nothing to compare with, and go on. */
export function unchanged(all: Event[], file: string) {
  const kept = frozen(all)
  return !kept || kept[0] === hash(file)
}

export type Result = 'met' | 'not met' | 'not seen'
/** Each frozen criterion with the last answer of each check about this version. Empty in runs that froze none. */
export function answers(all: Event[], head: string) {
  const said = (check: 'review' | 'qa', id: string) => all.findLast(e => e.kind === `${check}.verdict` && e.commit === head)
    ?.note.match(new RegExp(`(?:^|\\n|^\\w+: )(MET|NOT MET|NOT SEEN): ${id}: `))?.[1].toLowerCase() as Result | undefined
  return (frozen(all) ?? []).slice(1).map(line => {
    const id = line.split(':')[0]
    return { id, line, review: said('review', id), qa: said('qa', id) }
  })
}
type Answered = ReturnType<typeof answers>[number]
export const seen = (c: Answered) => c.review === 'met' || c.qa === 'met'
export const told = (c: Answered) => [c.review && `review: ${c.review}`, c.qa && `QA: ${c.qa}`].filter(Boolean).join('; ') || 'nobody answered'
