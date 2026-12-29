# DeadFlow

DeadFlow takes a request in plain words and coordinates analysis, development, checks, human approval and delivery on an existing repository. It is an engine, a command, a web page that only reads, an MCP server and hooks. The 3D viewer, the flow for large features and releases are left for later.

## What to read

- [README](README.md): what it is, how to install it and how to use it.
- [How a run moves](docs/flow.md): current behavior, retries and delivery.
- [Events](docs/events.md): the contract that hooks and external interfaces depend on.
- [Configuration](docs/configuration.md): the `.deadflow/` folder of each project, and the environment variables.
- [Design](docs/design.md): decisions, known limits and what is missing.

Each fact lives in one of them; link to it from the others. `notes/` and `work/` are not in the repository: if they exist, the first holds notes between sessions and the second holds separate Git repositories to try DeadFlow on. DeadFlow works and passes its tests without them. For changes in one of those projects, read its own instructions and use Git from its own root.

## Where to work

| Path | Responsibility |
| --- | --- |
| `core/main.blood`, `core/log.blood` | The engine's process, saving and recovering the log, human decisions, hooks and cancelling. |
| `core/gate.blood`, `core/tests.blood` | Integration rules by commit, and verification of the model. |
| `agents/flow.ts`, `agents/project.ts` | Orchestration from the log, and validation of `.deadflow/flow.json` from the starting commit. |
| `agents/init.ts` | `deadflow init`: writing the `.deadflow/` of a project in a temporary worktree, trying it and handing it over. |
| `agents/real.ts`, `agents/claude.ts`, `agents/codex.ts` | Instructions, running the models and working out the verdict. Claude analyzes and develops. Codex reviews and does QA. |
| `agents/kinds.ts`, `agents/compose.ts`, `agents/api-tools.ts` | Tests and QA on the version under test, for each kind of project. |
| `agents/tools.ts`, `agents/kymo.ts`, `agents/simulator.ts` | What the tester uses: the tools DeadFlow brings, those a project declares, a private browser and a simulator of the run. |
| `agents/swift.ts`, `agents/package.ts`, `agents/exec.ts` | Isolated Swift tests, packaging the test app and running programs with a clean environment. |
| `agents/git.ts` | Git without the programs that the person's repository configures: where agents write, to see what is not committed, submodules included, and to compare two versions in a repository of its own, for the terminal and the page. |
| `agents/accounts.ts` | Checks that Claude and Codex use the quota included in a personal subscription, before sending them the request. |
| `agents/criteria.ts`, `agents/notices.ts`, `agents/weaker.ts` | Frozen criteria, notices and comparison of tests. `weakening.py` is an unchanged copy from ODD-H 0.22.0: change it there and copy it again. |
| `agents/cli.ts`, `agents/mcp.ts`, `agents/state.ts`, `agents/run.ts` | Command and MCP server, shared state, creating runs and talking to the engine. |
| `agents/notify.ts` | The default hook: a macOS notification when a run waits for the person. |
| `viewer/board.ts`, `viewer/server.ts` | `deadflow view`: turning a log into versions and stages, and serving it on this computer. |
| `viewer/page.html`, `viewer/page.css`, `viewer/page.js` | The page. It has no build step and no dependencies. |
| `agents/deliver.ts` | Preparing and opening the pull request on GitHub after approval. |

## Contracts to preserve

- `events.jsonl` is a run's source of truth. The engine adds and syncs each line before telling the hook. Consumers follow `seq`, read only complete lines, tolerate new kinds and treat `note` as untrusted text. Hook notifications can be lost. Keep `docs/events.md` up to date when the contract changes.
- Each run takes its configuration from the starting commit, keeps it in `run.json` and develops in a Git worktree of the project, on the branch `deadflow/ID`. The person's files, branches and Git configuration are never changed, and the worktree is removed when the run ends. Runs without `source` in `run.json` are from before and have a clone. Development's changes to `.deadflow/` and to the worktree's `.git` are discarded before the commit, and before any other use of Git. The type of request picks the checks, nested groups run in parallel, and `approval` always closes the flow.
- Keep the independent control in Blood. Integration needs every required check and human approval for the current commit. Real approval belongs to the person, in their terminal. To test it, use temporary runs with simulated agents.
- The flow resumes from the log and the reports already saved. Keep compatibility with runs from before `flow.required` and `criteria.frozen`. A technical failure, or an `unverified` verdict without a failed check, leaves the run resumable. A failed check sends the version back to development.
- The viewer only reads: it answers nothing but GET, only to this computer, and leaves approving to the terminal. The page adds text as text, never as HTML, because models wrote most of it.
- `integrated` records the intention to deliver. The confirmation is `merged` or `pull_request.opened`. `merge` leaves the approved version in the branch `deadflow/ID`, for the person to merge. Delivery by pull request opens one into the starting branch with the approved files, and keeps the `.deadflow/` that GitHub has. `pull_request.prepared` saves the exact commit before anything is published. Resuming must reuse a pull request that is already open with that commit, and stop without touching GitHub if it differs or if something is published without that record: never infer the commit.

## Verifying a change

Use macOS, Blood 0.0.23 and Node.js 24.12 or later, which runs TypeScript directly. `blood` below is that version of the compiler; if it is not in the `PATH`, look for it in `.toolchain/blood-0.0.23/`. Node dependencies are declared with exact versions in `agents/package.json`; if they are missing, install them with `(cd agents && npm ci --ignore-scripts)`.

From the root:

```sh
(cd core && blood test)
(cd core && mkdir -p build && blood build deadflow.main -o build/deadflow)
node --test --test-timeout=60000 core/test/engine.test.ts
node --test --test-timeout=60000 agents/test/*.test.ts
node --test --test-timeout=60000 viewer/test/*.test.ts
agents/node_modules/.bin/tsc -p agents/tsconfig.json
```

Rebuild `core/build/deadflow` before testing changes in the engine. The suites use simulated agents and temporary folders. Run them separately, because the engine's recovery tests depend on timing. The restart tests in `agents/test/` need `pgrep` to be able to list processes. Where no terminal can be opened, the test of `deadflow diff` in a terminal is reported as skipped: its color, pager and Ctrl-C are then not tested. For an isolated manual test, `DEADFLOW_RUNS` changes the folder of the runs and `DEADFLOW_PARTS` allows using `agents/test/fake.ts`; the README has a complete example.

A real run spends the person's Claude and Codex subscriptions and needs, depending on the project, Swift, Fingertip, Kymo or Docker Compose. Delivery by pull request uses their Git and `gh` credentials. `agents/test/judge.ts RUN_ID COMMIT...` also calls the real reviewer: it shows how it judges known commits before its instructions are changed.
