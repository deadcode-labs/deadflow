# Configuration

A project says how it is worked on in a `.deadflow/` folder, committed with its code. Without it, or with an error in it, DeadFlow rejects the request before spending anything and says what is missing.

- [Writing it with `deadflow init`](#writing-it-with-deadflow-init)
- [`flow.json`](#flowjson)
- [Tests and QA of a macOS app](#tests-and-qa-of-a-macos-app)
- [Tests and QA of an iOS app](#tests-and-qa-of-an-ios-app)
- [Tests and QA of an API](#tests-and-qa-of-an-api)
- [QA of a website](#qa-of-a-website)
- [Another tool for QA](#another-tool-for-qa)
- [The guide for the tester](#the-guide-for-the-tester)
- [Delivery](#delivery)
- [Environment variables](#environment-variables)

The folder is read once, from the commit the run starts from, and kept with the run. Whatever an agent changes in it is discarded before each commit, so a run cannot change how it is judged.

## Writing it with `deadflow init`

`deadflow init [REPO]` writes the folder for you:

1. It makes a temporary worktree of the last commit. Your uncommitted changes are not in it.
2. Claude reads the project and writes `.deadflow/`. It uses your subscription, like a run. Nothing it changes outside that folder is kept.
3. DeadFlow runs the tests and packages the app, or starts the service. No model takes part, and the tester does not use the result yet.
4. If something fails, Claude gets the error and corrects it, up to five tries in all.
5. The folder is copied to your project, without committing it, with what you should know. If it still fails, you get it anyway with the error, and the command ends with 1. One that asks for what it [cannot have](#what-claude-cannot-write) is never copied.

### What Claude cannot write

Delivery is a pull request when `origin` is on GitHub, and a merge otherwise. Both that and `flows` are fixed: Claude cannot choose them. It cannot declare [a tool of its own](#another-tool-for-qa) either, and a Compose file that asks for ports, folders of the Mac or privileges is refused before Docker starts it. So a project whose result is not an app, a website or a service has to be configured by hand.

The networks and volumes of that file have to belong to the run, because they are removed with it. The simple way is to leave out their `name`: Compose then gives them one of the run. A `name` is accepted only if it starts with `${COMPOSE_PROJECT_NAME}_` and could not be of another Compose project: `${COMPOSE_PROJECT_NAME}_data` is fine, and `${COMPOSE_PROJECT_NAME}_cache_data` is not.

### With a folder already there

If the project already has a `.deadflow/` folder, committed or not, `init` only tries it. It uses no model and changes nothing, so it is also the way to check what you wrote or corrected.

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

Every key is required except `network`, and unknown ones are an error.

| Key | What it says |
| --- | --- |
| `about` | What the project is, in one sentence for the agents |
| `read` | Files with the project's conventions, from the root of the repository. Can be empty |
| `flows` | The checks for each type of request |
| `tests` | How it is tested: `swift`, `compose` or `script` |
| `qa` | How the result is used: `mac-app`, `ios-app`, `web`, `api` or `build`, with a guide for the tester |
| `delivery` | What happens once you approve |
| `network` | `true` to [let tests and packaging use the network](#the-network). Without it, they cannot |

In `flows`, analysis decides whether the request is a `bug`, a `feature` or a `task`, and that picks the list. The checks are `tests`, `review` and `qa`:

- They run in order, and each one starts only if the one before it passed. Put QA after the review: it is the slowest check, and this way it is not spent on a version the review rejects.
- Those in a nested list, as in `["tests", ["review", "qa"], "approval"]`, run at the same time and all of them end, even if one fails. A version that passes is ready sooner and one that fails gets every report at once, but QA is paid for in every version.
- Each list needs at least one check, none twice, and `approval` at the end.

Any kind of `tests` goes with any kind of `qa`. A project with no tests of its own can use `script` with one that only builds.

## Tests and QA of a macOS app

| Key | What it says |
| --- | --- |
| `tests.folder` | Folder of the Swift package, from the root of the repository. DeadFlow runs its tests there |
| `qa.package` | Script that packages the app, from the root of the repository |
| `qa.guide` | File in `.deadflow/` with [what the tester has to know](#the-guide-for-the-tester) |

DeadFlow calls the packaging script as `SCRIPT empaquetar FOLDER`. The script has to be executable and leave exactly one `.app` in that folder. It runs together with the tests, so a version that cannot be packaged is rejected before the review.

Tests and packaging run in a sandbox with an empty home, no Git data and, unless the project asks for it, no [network](#the-network). The app then gets an identity and a data folder of its own, so it does not touch the one you have installed. QA drives it with Fingertip.

A package with no `swift test`, or with more to check, can use a script instead: `"tests": { "kind": "script", "run": "scripts/check" }`. It is an executable file, from the root of the repository, that runs in the same sandbox. Its exit code is the result.

macOS does not allow a sandbox inside another. When the script calls `swift` itself, it has to add `--disable-sandbox`; `xcodebuild` is already prepared for it, unless the project uses Swift packages. Then it also needs `-IDEPackageSupportDisableManifestSandbox=YES -IDEPackageSupportDisablePluginExecutionSandbox=YES`. Keep what it builds in `.build`, with `-derivedDataPath` and `-clonedSourcePackagesDirPath`: DeadFlow keeps that folder between versions, so the next ones build in seconds.

### The network

`"network": true` is for a project that downloads its dependencies, serves something to its own tests or loads pages in WebKit, which needs the network even for local ones. It covers everything that runs in this sandbox: `swift` and `script` tests, and packaging of any kind.

It is all or nothing: the code under test can reach the internet and also what your Mac serves to itself, such as a development database. Files and the sockets of other programs stay out of reach.

## Tests and QA of an iOS app

```json
{
  "tests": { "kind": "script", "run": "scripts/check" },
  "qa": { "kind": "ios-app", "guide": "qa.md", "package": "scripts/package", "device": "iPhone 18 Pro" }
}
```

`qa.package` is called as for a macOS app, and leaves one `.app` built for the simulator. `qa.device` is a model from `xcrun simctl list devicetypes`.

Each QA creates a simulator, installs the app in it and deletes it at the end. Yours are not touched. QA drives it with Fingertip, whose keyboard types only what a US keyboard has. An app in the simulator uses the Mac's network.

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

## QA of a website

```json
{
  "qa": { "kind": "web", "file": "compose.yml", "guide": "qa.md", "app": "web", "port": 3000 }
}
```

| Key | What it says |
| --- | --- |
| `qa.file` | Compose file, in `.deadflow/`, with [the same advice as an API](#tests-and-qa-of-an-api) |
| `qa.app` | Service that answers the browser. Give it a health check |
| `qa.port` | Port where that service listens, inside its network |

DeadFlow adds a container of its own that lets this Mac reach that port. The service needs no published port, and its network can stay `internal`. A site that has to know its own address can take it from `DEADFLOW_URL`.

QA drives the site with Kymo. It opens a private copy with an empty profile, so it does not see your sessions or your saved logins.

## Another tool for QA

`mac-app` and `ios-app` use Fingertip, and `web` uses Kymo. A project can declare another MCP server in `qa.tool`, with no change in DeadFlow:

```json
{
  "qa": {
    "kind": "web", "file": "compose.yml", "guide": "qa.md", "app": "web", "port": 3000,
    "tool": {
      "name": "browser",
      "command": "/opt/homebrew/bin/my-browser-mcp",
      "args": ["--start", "{url}"],
      "tools": ["open", "click", "type", "read"],
      "acts": ["click", "type"],
      "instructions": "browser.md"
    }
  }
}
```

| Key | What it says |
| --- | --- |
| `name` | Short name of the server |
| `command`, `args` | Program, with its absolute path, and its arguments |
| `tools` | The only tools the tester gets. Without it, all of them |
| `acts` | Those that use the result. QA passes only if one of them worked. Without it, any counts |
| `instructions` | File in `.deadflow/` that tells the tester how to use them |

`args` and the instructions can name what DeadFlow prepared:

| Kind of QA | Names |
| --- | --- |
| `mac-app` | `{app}`, `{bundle_id}`, `{home}`, `{run}` |
| `ios-app` | `{app}`, `{bundle_id}`, `{udid}`, `{run}` |
| `web` | `{url}`, `{run}` |
| `build` | `{folder}`, `{run}` |

`{home}` is the data folder of the app. It is a short link in `~/.deadflow/`, so that the app and its tool can meet at a socket in it.

`tool` can also be a list, with the ones DeadFlow brings by name. The tester gets them all, and using the result through any of them is enough. This is how to test an app that is an MCP server itself:

```json
{
  "tool": [
    "fingertip",
    { "name": "tasks", "command": "/usr/bin/env", "args": ["HOME={home}", "{app}/Contents/MacOS/Tasks", "--mcp"], "instructions": "tasks.md" }
  ]
}
```

`build` is for a result that is none of the others, such as a game or a command. `qa.package` leaves whatever it wants in the folder, and `qa.tool` is required.

The server runs as you, outside any sandbox. An `api` takes no `tool`: to test a service with your own, declare it as `web`.

## The guide for the tester

A text file for someone who will use the result without seeing the code. Analysis reads it too, so that the acceptance criteria can be checked in those conditions. Say:

- What it starts with, for example an empty database, and how to create what is needed.
- How to get in: addresses, how to sign in, the main calls.
- What cannot be tested there.
- What is already known to be slow or odd, so that it is not reported as a defect of the change.

## Delivery

**`"merge"`** leaves the approved version in the branch `deadflow/ID` of your repository. Merging it into yours is up to you: `git merge SHA`, with the full SHA of the approved commit, which DeadFlow shows.

**A pull request** goes to the branch the run started from:

```json
{ "delivery": { "kind": "pull-request", "repository": "OWNER/REPO" } }
```

- It is opened only when you approve, with your own `git` and `gh` session. DeadFlow does not merge it.
- It has a single commit with exactly the approved files. `.deadflow/` stays as it is on GitHub.
- GitHub must already have the commit the run starts from. If not, the request is rejected at the beginning.
- If it is interrupted, resuming finds the pull request that was already open and [checks that it is the right one](flow.md#stopping-and-resuming).

## Environment variables

| Variable | What it changes | If it is not set |
| --- | --- | --- |
| `DEADFLOW_RUNS` | Folder that holds the runs | `~/Library/Caches/DeadFlow/runs` |
| `DEADFLOW_HOOK` | Script told about each new event. See [Following a run](events.md#following-a-run) | `agents/notify.ts`, which shows a macOS notification when a run waits for the person |
| `DEADFLOW_DOCKER` | Path of the Docker program | `/usr/local/bin/docker` |
| `DEADFLOW_PARTS` | Module that does the work of the agents. `agents/test/fake.ts` simulates it | `agents/real.ts` |
