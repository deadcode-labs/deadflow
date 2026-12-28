// Did development make the existing tests say less? weakening.py is ODD-H's own file, copied unchanged from
// odd-h/lib/odd_core at 0.22.0: to update it, copy it again.
import { execFileSync } from 'node:child_process'
import { guarded } from './git.ts'

const script = `import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from weakening import weakened
print(json.dumps(weakened(Path(sys.argv[2]), sys.argv[3], sys.argv[4])))`

/**
 * Test files that were in `base` and are weaker in `commit`, one line each. It counts and compares text, so it can be
 * wrong both ways: it tells the reviewer and the person where to look and rejects nothing by itself.
 */
export function weaker(repo: string, base: string, commit: string): string {
  try {
    const found: [string, string[]][] = JSON.parse(execFileSync('/usr/bin/python3', ['-I', '-B', '-c', script, import.meta.dirname, repo, base, commit],
      { env: guarded(repo), encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }))
    return found.map(([path, signals]) => `WEAKER TESTS: ${path.replace(/\s+/g, ' ')}: ${signals.join(', ')}`).join('\n')
  } catch (error) {
    return `WEAKER TESTS: they could not be compared: ${String((error as Error).message).trim().split('\n').at(-1)}`
  }
}
