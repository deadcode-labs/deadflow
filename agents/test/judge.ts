// Asks the real reviewer for its verdict on commits of a finished run, to check its criterion before trusting it: judge.ts RUN_ID COMMIT...
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '../flow.ts'
import { legacy } from '../project.ts'
import parts from '../real.ts'
import { guarded } from '../git.ts'
import { removeWorktree } from '../run.ts'
import { weaker } from '../weaker.ts'

const [id, ...commits] = process.argv.slice(2)
const dir = join(process.env.DEADFLOW_RUNS ?? join(homedir(), 'Library/Caches/DeadFlow/runs'), id)
const run = { ...JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')), dir }
const analysis = JSON.parse(readFileSync(join(dir, 'out/analysis.json'), 'utf8'))
await Promise.all(commits.map(async commit => {
  // The worktree of a run goes when it ends, so each commit gets one here.
  const out = mkdtempSync(join(tmpdir(), 'deadflow-judge-')), repo = run.source ? join(out, 'repo') : join(dir, 'repo')
  if (run.source) execFileSync('git', ['-C', run.source, 'worktree', 'add', '-q', '--detach', repo, commit], { env: guarded(run.source) })
  const c: Context = { run, project: run.flow ?? legacy(), repo, out, signal: new AbortController().signal, returned: [], earlier: '', weaker: weaker(repo, run.base, commit), note: async () => {} }
  const v = await parts.review(c, analysis, commit).finally(() => { if (run.source) removeWorktree(run.source, repo) })
  console.log(`== ${commit.slice(0, 8)} ${v.verdict}\n${v.report}\n`)
}))
