#!/usr/bin/env node
// The deadflow command: everything a person does with a run, from the terminal. ~/bin/deadflow links here.
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { compare } from './git.ts'
import { init } from './init.ts'
import { root } from './run.ts'
import { serve } from '../viewer/server.ts'
import { ask, cancel, clean, decide, describe, events, repository, resume, runs, saved, state } from './state.ts'

const usage = `usage: deadflow [COMMAND]
  deadflow                          the runs, the newest first
  deadflow init [REPO]              prepare a project: write its .deadflow folder and try it
  deadflow new [REPO] "REQUEST"     start a run; REPO is this folder if left out
  deadflow status ID [--full]       what tests, review and QA said, and what comes next
  deadflow watch [ID]               follow a run; Ctrl-C stops watching, not the run
  deadflow view                     open a web page with the runs; it only reads
  deadflow diff [ID] [COMMIT]       the change that waits for you, or that of another version
  deadflow approve [ID] [COMMIT]    show what approving does, ask, and deliver it
  deadflow return [ID] "REASON"     send the change back to development
  deadflow resume [ID]              go on with a run that stopped
  deadflow cancel ID                stop a run for good
ID can be its first letters, or left out when only one run fits.`

const says: Record<string, string> = { waiting_for_person: 'waits for you', gave_up: 'gave up' }
const label = (name: string) => says[name] ?? name
const print = (text = '') => console.log(clean(text))
const short = (text: string, size: number) => { const line = text.split('\n')[0]; return line.length > size ? line.slice(0, size - 1) + '…' : line }
class Usage extends Error {}

function pick(given: string | undefined, fits: string[]) {
  const found = given === undefined ? runs().filter(id => fits.includes(state(id).name)) : matches(given)
  if (found.length === 1) return found[0]
  throw Error(found.length ? `several runs fit, say which: ${found.join(', ')}`
    : given === undefined ? `no run to choose: none is in the state "${fits.map(label).join('" or "')}"` : `there is no run ${given}`)
}
const matches = (given: string) => { const all = runs(); return all.includes(given) ? [given] : given ? all.filter(id => id.startsWith(given)) : [] }

function list() {
  const all = runs()
  if (!all.length) return print('No runs yet. Start one with: deadflow new REPO "REQUEST"')
  for (const id of all) print(`${id}  ${label(state(id).name).padEnd(13)}  ${short(saved(id).request, 90)}`)
}

function status(id: string, full = false) {
  const d = describe(id)
  // What was checked is only worth its length on request, and notices have their own section while someone has to decide.
  const brief = (text?: string) => {
    if (full || !text) return text
    const [, verdict, report] = text.match(/^(\w+): ([^]*)$/) ?? [, '', text], lines = report.split('\n')
    const seen = lines.filter(l => /^(MET|SEEN): /.test(l)).length
    const kept = lines.filter(l => !/^(MET|SEEN): /.test(l) && !(d.know_before_deciding && l.startsWith('NEARBY: '))).join('\n').trim()
    return [verdict, kept && (verdict ? ': ' : '') + kept, seen && ` (${seen} checks described, see them with --full)`].filter(Boolean).join('')
  }
  print(`${id}: ${label(d.state)}${d.state === 'working' && d.stage ? `, ${d.stage}` : ''}`)
  const section = (title: string, text?: string) => { if (text) print(`\n${title}\n  ${text.trim().replaceAll('\n', '\n  ')}`) }
  section('Request', d.request)
  section('Analysis', d.analysis)
  section('Criteria', d.criteria.join('\n'))
  section(`Change${d.commit ? ` (version ${d.versions}, ${d.commit.slice(0, 8)})` : ''}`, d.change)
  section('Sent back before', d.rejected_before.join('\n'))
  section('Tests', d.tests)
  section('Review', brief(d.review))
  section('QA', brief(d.qa))
  section('Know before deciding', d.know_before_deciding)
  section('Result', d.result)
  section('Error', d.error)
  if (d.state === 'waiting_for_person') {
    section('Approving', d.approving)
    section('Next', [`deadflow diff ${id}`, ...(d.app ? [`open '${d.app}'`] : []), `deadflow approve ${id}`, `deadflow return ${id} "REASON"`].join('\n'))
  }
  if (d.state === 'stopped') section('Next', `deadflow resume ${id}`)
}

/** Prints each event as it is saved, until the run needs someone or ends. */
async function watch(id: string, from = 0) {
  for (let seen = from; ; await sleep(200)) {
    // The state is read first, so what led to it is always printed.
    const { name } = state(id), all = events(id)
    for (const e of all.slice(seen)) if (e.kind !== 'progress')
      print(`${new Date(e.at_ms).toTimeString().slice(0, 8)}  ${e.stage.padEnd(11)}  ${e.kind}${e.note ? `  ${short(e.note, 100)}` : ''}`)
    seen = all.length
    if (name !== 'working') return name
  }
}

async function approve(id: string, given?: string) {
  const d = describe(id)
  if (d.state !== 'waiting_for_person') throw Error(`run ${id} is ${label(d.state)}; there is nothing to approve`)
  if (given && (given.length < 7 || !d.commit!.startsWith(given))) throw Error(`the version waiting is ${d.commit}, not ${given}`)
  // Approving is a person's: there is no option to skip the question.
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('approving asks for an answer, so it needs a terminal with a person in front')
  const before = events(id).length
  status(id)
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  // Closing the input is a no, and must not leave the question hanging.
  const reply = await Promise.race([terminal.question(clean(`\nApprove ${d.commit!.slice(0, 8)}? It ${d.approving}. [y/N] `)),
    new Promise<string>(no => terminal.once('close', () => no('')))])
  terminal.close()
  if (!/^(y|yes|s|si|sí)$/i.test(reply.trim())) { print('Not approved; it keeps waiting.'); return 1 }
  await decide(id, d.commit!)
  const name = await watch(id, before)
  const { result, error } = describe(id)
  print(`\n${result ?? error ?? label(name)}`)
  return name === 'done' ? 0 : 1
}

async function diff(id: string, given?: string) {
  const { commit: last, all } = state(id), { base } = saved(id)
  if (!last) throw Error(`run ${id} has no version yet`)
  const commit = given === undefined ? last : given.length < 7 ? undefined : all.find(e => e.kind === 'commit' && e.commit.startsWith(given))?.commit
  if (!commit) throw Error(`run ${id} has no version ${given}`)
  // Ctrl-C has to wait for Git, which waits for its pager, before what they read is removed.
  const stop = new AbortController(), abort = () => stop.abort(Error('stopped'))
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, abort)
  // The terminal and the pager are the person's; what else is said to Git is not taken from their environment.
  const mine = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') || name === 'GIT_PAGER'))
  try {
    return await compare(repository(id), base, commit, (own, env) => new Promise<number>((done, fail) => {
      stop.signal.throwIfAborted()
      // With a HOME, Git would also read the attributes of the account, which can hide a change.
      const git = spawn('/usr/bin/git', ['--git-dir', own, '-c', 'core.attributesFile=/dev/null', 'diff', base, commit, '--'], { stdio: 'inherit', env: { ...env, ...mine } })
      stop.signal.addEventListener('abort', () => git.kill())
      git.on('error', fail).on('close', code => done(code ?? 1))
    }))
  } catch (e) { throw stop.signal.aborted ? stop.signal.reason : e }
}

async function prepare(folder: string) {
  // Ctrl-C has to remove what is being tried before leaving.
  const stop = new AbortController(), abort = () => stop.abort(Error('stopped; nothing was changed'))
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, abort)
  let r
  try { r = await init(resolve(folder), stop.signal, line => print(`${new Date().toTimeString().slice(0, 8)}  ${line}`)) }
  catch (e) { throw stop.signal.aborted ? stop.signal.reason : e }
  const list = (title: string, lines: string[]) => { if (lines.length) print(`\n${title}\n${lines.map(l => '  ' + l.trim().replaceAll('\n', '\n  ')).join('\n')}`) }
  print(`\n${r.existing ? 'It already had a .deadflow folder, which was tried and not changed' : `Written in ${r.repo}, not committed`}: ${r.problem ? 'IT DOES NOT WORK YET' : 'it works'}.`)
  if (r.summary) print(r.summary)
  if (!r.existing) list('Files', r.files)
  list('Tried', r.tried ? [r.tried] : [])
  list('What is wrong', r.problem ? [r.problem.slice(-3000)] : [])
  list('You should know', [...r.missing, ...(r.dirty ? ['Your uncommitted changes were not included: DeadFlow works from the last commit.'] : [])])
  list('Next', r.problem ? [`Fix it and try again with: deadflow init '${r.repo}'`]
    : [...(r.existing ? [] : ['Look at the files.']), `git -C '${r.repo}' add .deadflow && git -C '${r.repo}' commit -m "Configure DeadFlow" -- .deadflow`, `deadflow new '${r.repo}' "WHAT YOU WANT"`])
  return r.problem ? 1 : 0
}

async function main([command, ...args]: string[]): Promise<number> {
  const upTo = (most: number, least = 0) => { if (args.length > most || args.length < least) throw new Usage() }
  switch (command) {
    case undefined: case 'list': upTo(0); list(); return 0
    case 'help': case '-h': case '--help': print(usage); return 0
    case 'init': {
      upTo(1)
      const [folder = '.'] = args
      if (!existsSync(folder) || !statSync(folder).isDirectory()) throw Error(`there is no folder ${folder}`)
      return prepare(folder)
    }
    case 'new': {
      upTo(2, 1)
      const [repo, request] = args.length === 2 ? args : ['.', args[0]]
      // A lone folder is a request someone forgot to write, not a request.
      if (!request.trim() || args.length === 1 && existsSync(request)) throw new Usage()
      if (!existsSync(repo) || !statSync(repo).isDirectory()) throw Error(`there is no folder ${repo}`)
      const { id, from, warning } = await ask(resolve(repo), request)
      print(`${id} started from ${from}.${warning ? ` ${warning}` : ''}\nIt goes on by itself. To follow it: deadflow watch ${id}`)
      return 0
    }
    case 'status': {
      const full = args.at(-1) === '--full' && !!args.pop()
      upTo(1, full ? 1 : 0)
      if (args.length) status(pick(args[0], []), full); else list()
      return 0
    }
    case 'watch': {
      upTo(1)
      const id = pick(args[0], ['working', 'waiting_for_person', 'stopped'])
      await watch(id); print(); status(id)
      return 0
    }
    case 'view': {
      upTo(0)
      const { url } = await serve()
      print(`${url}\nCtrl-C closes it; the runs go on.`)
      if (process.stdout.isTTY) spawn('/usr/bin/open', [url], { stdio: 'ignore' })
      return 0
    }
    case 'diff': {
      upTo(2)
      return diff(pick(args[0], ['waiting_for_person']), args[1])
    }
    case 'approve': upTo(2); return approve(pick(args[0], ['waiting_for_person']), args[1])
    case 'return': {
      upTo(2, 1)
      const reason = args.at(-1)!
      if (!reason.trim() || args.length === 1 && matches(reason).length) throw new Usage()
      const id = pick(args.length === 2 ? args[0] : undefined, ['waiting_for_person']), { commit } = state(id)
      await decide(id, commit, reason)
      print(`${id}: ${commit.slice(0, 8)} went back to development.\nTo follow it: deadflow watch ${id}`)
      return 0
    }
    case 'resume': {
      upTo(1)
      const id = pick(args[0], ['stopped'])
      await resume(id)
      print(`${id} goes on.\nTo follow it: deadflow watch ${id}`)
      return 0
    }
    case 'cancel': {
      upTo(1, 1)
      const id = pick(args[0], [])
      await cancel(id)
      print(`${id} cancelled. Its log is kept in ${join(root, id)}, and its versions can still be seen with deadflow diff ${id}`)
      return 0
    }
    default: throw new Usage()
  }
}

// Not process.exit: it would cut what is still being written to a pipe.
try { process.exitCode = await main(process.argv.slice(2)) }
catch (e) {
  console.error(e instanceof Usage ? usage : `deadflow: ${clean((e as Error).message)}`)
  process.exitCode = e instanceof Usage ? 2 : 1
}
