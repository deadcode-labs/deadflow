import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { confined } from '../compose.ts'
import { deliveryFor } from '../init.ts'

test('only a repository on GitHub is delivered as a pull request', () => {
  for (const url of ['https://github.com/a/b.c', 'https://github.com/a/b.c.git', 'https://x@github.com/a/b.c/', 'git@github.com:a/b.c.git', 'ssh://git@github.com/a/b.c.git'])
    assert.deepEqual(deliveryFor(url), { kind: 'pull-request', repository: 'a/b.c' }, url)
  for (const url of ['', '/Users/a/b', 'https://gitlab.com/a/b', 'https://github.com.evil.org/a/b']) assert.equal(deliveryFor(url), 'merge', url)
})

const docker = process.env.DEADFLOW_DOCKER ?? '/usr/local/bin/docker'
// Reading a file needs the program, not its service.
test('a Compose file nobody looked at gets nothing of this Mac', { skip: spawnSync(docker, ['compose', 'version']).status !== 0 && 'there is no Docker Compose' }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'deadflow-init-test-'))), flow = join(root, 'flow'), checkout = join(root, 'code')
  mkdirSync(flow); mkdirSync(checkout); writeFileSync(join(flow, 'Dockerfile'), 'FROM a\n'); symlinkSync('/etc', join(checkout, 'link'))
  const says = (app: object, more: object = {}) => {
    writeFileSync(join(flow, 'compose.yml'), JSON.stringify({ services: { app }, ...more }))
    return confined({ name: 'deadflow-test', flow, file: 'compose.yml', checkout }, new AbortController().signal)
  }
  const build = { context: '${DEADFLOW_CHECKOUT:?}', dockerfile: '${DEADFLOW_PROJECT:?}/Dockerfile' }
  assert.equal(await says({ build, init: true, profiles: ['x'], environment: { A: 'b' }, volumes: ['data:/data'], healthcheck: { test: ['CMD', 'true'], interval: '3s' }, depends_on: { db: { condition: 'service_healthy' } } },
    { networks: { default: { internal: true } }, volumes: { data: {} }, services: { app: { build, volumes: ['data:/data'] }, db: { image: 'mongo:7' } } }), undefined)
  for (const [app, more] of [[{ image: 'a', volumes: ['/:/mac'] }], [{ image: 'a', volumes: ['/var/run/docker.sock:/s'] }], [{ image: 'a', ports: ['80:80'] }], [{ image: 'a', privileged: true }],
    [{ image: 'a', network_mode: 'host' }], [{ image: 'a', env_file: '/etc/hosts' }], [{ build: '/etc' }], [{ build: { ...build, additional_contexts: { h: '/etc' } } }], [{ build: { ...build, dockerfile: '/etc/hosts' } }], [{ build: { ...build, dockerfile: '../../../../../../../../etc/hosts' } }],
    [{ build: { ...build, dockerfile: 'link/hosts' } }], [{ build: { ...build, context: '${DEADFLOW_CHECKOUT:?}/link' } }],
    [{ image: 'a', secrets: ['s'] }, { secrets: { s: { file: '/etc/hosts' } } }], [{ image: 'a', volumes: ['host:/h'] }, { volumes: { host: { driver_opts: { type: 'none', o: 'bind', device: '/' } } } }],
    [{ image: 'a' }, { networks: { default: { external: true, name: 'bridge' } } }]] as [object, object?][])
    assert.match(await says(app, more) ?? '', /cannot|has to/, JSON.stringify([app, more]))
  for (const hidden of ['"env\\x5ffile": /etc/hosts', '? "env_\\\n        file"\n      : /etc/hosts']) {
    writeFileSync(join(flow, 'compose.yml'), `services:\n    app:\n      image: a\n      ${hidden}\n`)
    assert.match(await confined({ name: 'deadflow-test', flow, file: 'compose.yml', checkout }, new AbortController().signal) ?? '', /escapes/)
  }
})
