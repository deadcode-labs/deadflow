# DeadFlow

You ask for a change in plain words. DeadFlow takes it through analysis, development, tests, code review and QA in a Git worktree of its own, and stops to ask you before delivering anything.

```text
request → analysis → development → tests → review → QA → your approval → pull request
                          ▲          │       │       │         │
                          └──────────┴───────┴───────┴─────────┘ what failed, or what you return
```

- **Different models do and check the work.** Claude analyzes and develops. Codex reviews the code and does QA by using the result, without seeing the code.
- **Only a person approves.** A separate engine refuses to deliver a version unless every required check, and your approval, are about that exact commit.
- **Your files and your branches are not touched.** Each run works in its own Git worktree, on a branch `deadflow/ID`, so you can go on working and have several at once.
- **It survives interruptions.** Every step is saved in a log, and a run that stopped goes on from there.

**Status: an experiment.** It has completed real requests on two projects, a macOS app and an API. It runs only on macOS, and events, commands and configuration can still change.

## Requirements

To install DeadFlow and run its tests:

- macOS 15 or later on Apple Silicon, with the Xcode Command Line Tools
- [Node.js](https://nodejs.org) 24.12 or later
- [Blood](https://github.com/anomalyco/blood) 0.0.23, the language of the engine

For real runs, also:

- **Claude**: a local Claude Code session with a personal subscription, and extra usage turned off
- **Codex**: a local session with ChatGPT Plus or Pro, and no extra credits
- **For macOS and iOS apps**: Xcode in `/Applications`, and [Fingertip](https://github.com/deadcode-labs/fingertip) open
- **For websites**: Docker with Compose, and Kymo in `/Applications`
- **For APIs**: Docker with Compose
- **To deliver pull requests**: the [GitHub CLI](https://cli.github.com), signed in

DeadFlow checks both accounts before sending them a request. It refuses to start a model if it cannot confirm that the work is covered by the subscription.

## Install

Install Blood 0.0.23 with its own installer:

```sh
curl -fsSLO https://github.com/anomalyco/blood/raw/v0.0.23/tools/install/install.sh
sh install.sh --version 0.0.23
export PATH="$HOME/.blood/bin:$PATH"
```

Then, from the root of this repository:

```sh
(cd agents && npm ci --ignore-scripts)
(cd core && mkdir -p build && blood build deadflow.main -o build/deadflow)
mkdir -p ~/bin && ln -s "$PWD/agents/cli.ts" ~/bin/deadflow
```

The last line gives you the `deadflow` command if `~/bin` is in your `PATH`. Without it, use `node agents/cli.ts` instead.

## Try it without spending anything

The tests use simulated agents, and you can too. This makes a small project and takes a request up to your approval in a few seconds, with no model, no Docker and no app:

```sh
export DEADFLOW_PARTS="$PWD/agents/test/fake.ts" DEADFLOW_RUNS="$(mktemp -d)"
demo="$(mktemp -d)" && git init -q -b main "$demo" && mkdir "$demo/.deadflow"
echo 'Nothing to know.' > "$demo/.deadflow/qa.md"
cat > "$demo/.deadflow/flow.json" <<'JSON'
{
  "about": "A demo.",
  "read": [],
  "flows": {
    "bug": ["tests", "review", "qa", "approval"],
    "feature": ["tests", "review", "qa", "approval"],
    "task": ["tests", "review", "approval"]
  },
  "tests": { "kind": "swift", "folder": "app" },
  "qa": { "kind": "mac-app", "guide": "qa.md", "package": "app/package" },
  "delivery": "merge"
}
JSON
git -C "$demo" add -A && git -C "$demo" commit -qm "Demo"

node agents/cli.ts new "$demo" "Show a message when the list is empty"
node agents/cli.ts watch
node agents/cli.ts approve
```

Before a real run, clear both variables: `unset DEADFLOW_PARTS DEADFLOW_RUNS`.

## Use it on a project

1. Prepare the project, once:

   ```sh
   cd ~/code/my-app
   deadflow init
   ```

   Claude reads the project and writes a `.deadflow/` folder that says how it is tested, used and delivered. DeadFlow tries it, has it corrected if something fails, and tells you what is missing. Look at the files and commit them. [Configuration](docs/configuration.md) explains each one.
2. Ask for a change:

   ```sh
   deadflow new ~/code/my-app "Going back to the task list loses the filter. Keep it."
   ```

3. Follow it, look at the result and decide:

   ```sh
   deadflow watch
   deadflow diff
   deadflow approve      # or: deadflow return "what is wrong"
   ```

   Or see it in the browser, with every version, what each check found and the change itself:

   ```sh
   deadflow view
   ```

   The page only reads. It shows the command to approve or return, and you run it in your terminal.

**A macOS notification tells you when a change waits for your approval.** It comes from Script Editor, and macOS may keep it in Notification Center without showing it ([why](docs/design.md#known-limits)). `deadflow` also lists the runs that wait, and the page puts them first.

A request took between 10 and 17 minutes to reach approval in the first real runs.

| Command | What it does |
| --- | --- |
| `deadflow` | Lists the runs, the newest first |
| `deadflow init [REPO]` | Writes the project's `.deadflow/` folder and tries it. If there is one, only tries it |
| `deadflow new [REPO] "REQUEST"` | Starts a run. `REPO` is the current folder if left out |
| `deadflow watch [ID]` | Follows a run until it needs you or ends. Ctrl-C stops watching, not the run |
| `deadflow status ID [--full]` | What tests, review and QA said, and what comes next |
| `deadflow view` | Opens a page with the runs, only on this computer. Ctrl-C closes it, not the runs |
| `deadflow diff [ID] [COMMIT]` | The change that waits for you, or that of another version of the run |
| `deadflow approve [ID] [COMMIT]` | Shows what approving will do, asks, and delivers |
| `deadflow return [ID] "REASON"` | Sends the change back to development |
| `deadflow resume [ID]` | Goes on with a run that stopped |
| `deadflow cancel ID` | Stops a run for good |

`ID` can be its first letters, or left out where it is optional and only one run fits.

### From a chat

DeadFlow is also an MCP server, so an agent can ask for changes and follow them. To add it to Claude Code, from the root of this repository:

```sh
claude mcp add --scope user deadflow -- node "$PWD/agents/mcp.ts"
```

| Tool | What it does |
| --- | --- |
| `pedir_cambio` | Starts a run |
| `ver_estado` | Lists the latest runs, or describes one |
| `devolver` | Sends a version back to development, with the person's reason |
| `cancelar` | Stops a run for good |

There is no tool to approve: the agent can only give you the command.

## Know before using it

- **Approval is not a security barrier against an agent on your Mac.** One with access to your terminal could imitate you. It prevents carelessness, not an attack.
- **Codex can read your whole disk while it reviews**, although it cannot write.
- **It brings QA for macOS apps, iOS apps, websites and APIs.** Websites and iOS apps have been tried only on small samples. For anything else, a project can [declare its own tool](docs/configuration.md#another-tool-for-qa).
- **The app under test, and any QA tool a project declares, run as you, outside the sandbox.** Tests and packaging stay inside, and reach the network only if the project [asks for it](docs/configuration.md#the-network).
- **A process that leaves its group survives cancelling.** If the engine dies suddenly, an agent that ignores the closing of its input can be left running.
- **Large features follow the same path as small ones**, and there is no release step.

## Documentation

| Document | What it answers |
| --- | --- |
| [How a run moves](docs/flow.md) | What each stage does, what sends work back, and what the engine guarantees |
| [Configuration](docs/configuration.md) | How to write `.deadflow/` for a project |
| [Events](docs/events.md) | How to build a UI or a hook on top of a run |
| [Design](docs/design.md) | Why it is built this way, and what is missing |
| [AGENTS.md](AGENTS.md) | Where the code is, what to preserve and how to verify a change |

## License

[MIT](LICENSE)
