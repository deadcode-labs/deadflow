// The hook a run has unless DEADFLOW_HOOK names another: notify.ts LOG. It tells the person, once for each version, that a run waits for them.
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { createInterface } from 'node:readline'
import { clean, saved, state } from './state.ts'

export type Notice = { title: string, text: string }

/** What to tell about the run now, if it waits and nobody was told about this version. Remembers it next to the log, because a hook starts again with each attempt. */
export function pending(log: string): Notice | undefined {
  const id = basename(dirname(log)), { name, all, commit } = state(id), told = `${log}.notified`
  if (name !== 'waiting_for_person' || existsSync(told) && readFileSync(told, 'utf8').split('\n').includes(commit)) return
  appendFileSync(told, commit + '\n')
  // Models wrote the summary.
  const summary = clean(all.findLast(e => e.kind === 'analysis.done')?.note.replace(/^\w+, \w+: /, '') ?? saved(id).request).replace(/\s+/g, ' ').slice(0, 120)
  return { title: 'DeadFlow waits for your decision', text: `${summary}\ndeadflow approve ${id}` }
}

if (import.meta.main) {
  const look = () => {
    const notice = pending(process.argv[2])
    // The text goes as an argument, never as part of the script.
    if (notice) execFile('/usr/bin/osascript', ['-e', 'on run {theText, theTitle}', '-e', 'display notification theText with title theTitle sound name "Glass"', '-e', 'end run', '--', notice.text, notice.title],
      error => { if (error) console.error(`could not notify: ${error.message}`) })
  }
  look()
  createInterface({ input: process.stdin }).on('line', look)
}
