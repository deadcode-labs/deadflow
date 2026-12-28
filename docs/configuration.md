# Configuration

A project says how it is worked on in a `.deadflow/` folder, committed with its code. Without it, or with an error in it, DeadFlow rejects the request before spending anything and says what is missing.

- [`flow.json`](#flowjson)
- [Tests and QA of a macOS app](#tests-and-qa-of-a-macos-app)
- [Tests and QA of an API](#tests-and-qa-of-an-api)
- [The guide for the tester](#the-guide-for-the-tester)
- [Delivery](#delivery)
- [Environment variables](#environment-variables)

The folder is read once, from the commit the run starts from, and kept with the run. Whatever an agent changes in it is discarded before each commit, so a run cannot change how it is judged.

## `flow.json`

```json
{
  "about": "Tasks, a macOS app in Swift. Its sources are in mac/.",
  "read": ["AGENTS.md"],
  "flows": {
    "bug": ["tests", "review", "qa", "approval"],
    "feature": ["tests", "review", "qa", "approval"],
    "task": ["tests", "review", "approval"]
  },
  "tests": { "kind": "swift", "folder": "mac" },
  "qa": { "kind": "mac-app", "guide": "qa.md", "package": "mac/package" },
  "delivery": "merge"
}
```

Every key is required, and unknown ones are an error.

| Key | What it says |
| --- | --- |
| `about` | What the project is, in one sentence for the agents |
| `read` | Files with the project's conventions, from the root of the repository. Can be empty |
| `flows` | The checks for each type of request |
| `tests` | How it is tested: `swift` or `compose` |
| `qa` | How the result is used: `mac-app` or `api`, with a guide for the tester |
| `delivery` | What happens once you approve |

In `flows`, analysis decides whether the request is a `bug`, a `feature` or a `task`, and that picks the list. The checks are `tests`, `review` and `qa`:

- They run in order, and each one starts only if the one before it passed. Put QA after the review: it is the slowest check, and this way it is not spent on a version the review rejects.
- Those in a nested list, as in `["tests", ["review", "qa"], "approval"]`, run at the same time and all of them end, even if one fails. A version that passes is ready sooner and one that fails gets every report at once, but QA is paid for in every version.
- Each list needs at least one check, none twice, and `approval` at the end.

## Tests and QA of a macOS app

| Key | What it says |
| --- | --- |
| `tests.folder` | Folder of the Swift package, from the root of the repository. DeadFlow runs its tests there |
| `qa.package` | Script that packages the app, from the root of the repository |
| `qa.guide` | File in `.deadflow/` with [what the tester has to know](#the-guide-for-the-tester) |

DeadFlow calls the script as `SCRIPT empaquetar FOLDER`. The script has to be executable and leave exactly one `.app` in that folder.

Tests and packaging run in a sandbox with no network, an empty home and no Git data. The app then gets an identity and a data folder of its own, so it does not touch the one you have installed. QA drives it with Fingertip.

## Tests and QA of an API

```json
{
  "tests": { "kind": "compose", "file": "compose.yml", "service": "tests" },
  "qa": {
    "kind": "api", "file": "compose.yml", "guide": "qa.md",
    "app": "app", "client": "client", "can_stop": ["mongo", "redis"]
  }
}
```

| Key | What it says |
| --- | --- |
| `tests.file`, `qa.file` | Compose file, in `.deadflow/` |
| `tests.service` | Service that runs the tests and ends. Its exit code is the result |
| `qa.app` | Service under test. Give it a health check: QA starts when it is healthy |
| `qa.client` | Service where the tester's scripts run. It needs Node 22, on the same network as the app |
| `qa.can_stop` | Services the tester may stop, to see what happens when they fail. Can be empty |

Every run uses its own Compose project, and removes its services, data and locally built images when it ends or is cancelled. The rest is up to your Compose file:

- Use `DEADFLOW_CHECKOUT`, the folder with the version under test, as the build context.
- Use `DEADFLOW_PROJECT` for files in `.deadflow/`, as they were when the run started.
- Do not publish ports or mount folders from the Mac.
- Make the network `internal`, so the code under test cannot reach anything else.
- Put `client` in a profile, so it does not start with the app.

```yaml
services:
  app:
    build:
      context: ${DEADFLOW_CHECKOUT:?}
      dockerfile: ${DEADFLOW_PROJECT:?}/Dockerfile
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://localhost:3000/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
      interval: 3s
      retries: 40

  client:
    image: node:22-bookworm-slim
    profiles: [client]
    init: true

networks:
  default:
    internal: true
```

When the tests pass, the report keeps only the output lines that start with `== ` or `Tests:`. If Docker, the network or npm fails, the attempt stops and can be resumed; the code is not blamed.

## The guide for the tester

A text file for someone who will use the result without seeing the code. Analysis reads it too, so that the acceptance criteria can be checked in those conditions. Say:

- What it starts with, for example an empty database, and how to create what is needed.
- How to get in: addresses, how to sign in, the main calls.
- What cannot be tested there.
- What is already known to be slow or odd, so that it is not reported as a defect of the change.

## Delivery

**`"merge"`** moves `main` in the run's own clone. Your repository does not change: you take the result from there.

**A pull request** goes to the branch the run started from:

```json
{ "delivery": { "kind": "pull-request", "repository": "OWNER/REPO" } }
```

- It is opened only when you approve, with your own `git` and `gh` session. DeadFlow does not merge it.
- It has a single commit with exactly the approved files. `.deadflow/` stays as it is on GitHub.
- GitHub must already have the commit the run starts from. If not, the request is rejected at the beginning.
- If it is interrupted, resuming finds the pull request that was already open.

## Environment variables

| Variable | What it changes | If it is not set |
| --- | --- | --- |
| `DEADFLOW_RUNS` | Folder that holds the runs | `~/Library/Caches/DeadFlow/runs` |
| `DEADFLOW_HOOK` | Script told about each new event. See [Following a run](events.md#following-a-run) | `agents/notify.ts`, which shows a macOS notification when a run waits for the person |
| `DEADFLOW_DOCKER` | Path of the Docker program | `/usr/local/bin/docker` |
| `DEADFLOW_PARTS` | Module that does the work of the agents. `agents/test/fake.ts` simulates it | `agents/real.ts` |
