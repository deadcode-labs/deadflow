# How a run moves

What DeadFlow does with a request today, step by step, and what makes it advance, go back or stop. Each event it saves along the way is described in [events.md](events.md). Why it works this way, and what is planned, is in [design.md](design.md).

- [The pieces](#the-pieces)
- [The path](#the-path)
- [Stage by stage](#stage-by-stage)
- [Going back, and limits](#going-back-and-limits)
- [What the engine guarantees](#what-the-engine-guarantees)
- [Stopping and resuming](#stopping-and-resuming)
- [Files of a run](#files-of-a-run)

## The pieces

| Piece | What it does |
| --- | --- |
| Engine (`core/`, in Blood) | Saves the events, takes the person's answers, tells the hook, and refuses what lacks evidence |
| Flow (`agents/flow.ts`) | Decides the next step and carries it out. The engine starts it |
| Agents | Claude analyzes and develops. Codex reviews and does QA |
| Project | Says in `.deadflow/flow.json` which checks each type of request goes through |
| Person | Asks, approves, returns or cancels |

**A project is in DeadFlow when it has a committed `.deadflow/flow.json`.** Without it, or with an error in it, a request is rejected before anything is created or spent, and the message says what is missing. There is no other list of projects. Its keys are in [configuration.md](configuration.md).

The flow keeps nothing in memory between steps: it reads the log, does the next thing that is missing, and reads it again. That is why resuming a run and going on with it are the same.

## The path

```text
request
   │
analysis ── freezes the criteria and picks the checks
   │
development ◄───────────────────────────────┐
   │ commit                                 │
checks (tests, review, QA) ── one failed ───┤
   │ all passed                             │
   │                                        │
approval ── the person returns it ──────────┘
   │ approved
delivery ── the run's branch, or a pull request
```

The checks and their order come from the project, by type of request. In `["tests", "review", "qa", "approval"]` each check starts only when the one before it has passed, so QA does not use a version the review rejected. Checks can also be [grouped to run at the same time](configuration.md#flowjson). `approval` is always the last one and cannot be left out.

## Stage by stage

### Request

1. Reads `.deadflow/flow.json` from the last commit of the repository. It is kept with the run, so later changes do not affect it.
2. If the project delivers pull requests, checks that it is on a branch and that GitHub already has that commit.
3. Makes a Git worktree of the repository in the run's folder, on a new branch `deadflow/ID`. Your files, your branch and your other worktrees stay as they are, and each run has its own, so several can work at once.
4. Starts the engine, which outlives whoever asked.

Uncommitted changes are not part of the run. DeadFlow warns about it, by the rules of `git status`, including what you chose to ignore in submodules. The hooks, the monitor and the filters that only the repository or a submodule configures do not run for this. A file that such a filter would leave as it was committed can therefore count as changed.

### Analysis

Claude reads the code, without changing it, and answers with the type, the size, a summary, a plan and the acceptance criteria. An analysis without criteria is an error.

- The criteria are numbered (`AC-1`, `AC-2`…) and frozen with the hash of the file that holds them. If the file changes later, the run stops until it is put back.
- The type picks the checks, and the engine keeps that list.
- The size does not change anything yet.

### Development

Claude edits files in the worktree and nowhere else. It cannot run commands. It receives the request, the analysis, the criteria and, from the second version on, why the previous one was rejected.

- It starts from the last version. Whatever an interrupted attempt left half done is dropped.
- Its changes to `.deadflow/` are discarded before the commit: it cannot change how it is judged.
- What it does to the worktree's `.git` is discarded too, and a repository created inside becomes a plain folder. Git runs programs named in those files. For the same reason, the hooks and the filters in your repository's own configuration do not run there; those of your user account, such as Git LFS, do when the change is committed.
- Ending without changing anything is an error.

### Tests

Run by DeadFlow, with no model, as the project says: a Swift package, a Docker Compose service or a script. When QA needs something packaged, such as an app, it is packaged at the same time.

Before the first check, the existing tests are compared with those the run started from. If some seem to check less, the reviewer has to say whether it is justified, and the person is told. That comparison alone rejects nothing.

Code that does not compile, or tests that fail, reject the version. A failure of the environment, such as Docker not answering, is an error of the attempt and is not blamed on the code.

### Review

Codex reads the change and can run read-only commands. It answers for each criterion and lists the defects it finds, each with its reach and its harm.

### QA

Codex uses the result without seeing the code: an app through Fingertip, a website through Kymo, an API from scripts in the project's own services, or whatever the project declares. It first repeats what failed in earlier versions, then the scenario of the request, and then each criterion.

### How a verdict is reached

DeadFlow does not take the agent's word for it. It works out the result from the details, in this order:

1. The agent said `unverified` → `unverified`, whatever else it found.
2. A defect that is everyday or serious → `failed`, even if the agent had said it passed.
3. The agent said `failed` → `failed`, unless all the defects it lists are both unusual and minor. Then it goes on as if it had passed.
4. A criterion that is not met → `failed`.
5. In QA, a criterion that was not seen, or was left without an answer → `unverified`. The reviewer only reads code, so this does not stop it.
6. Otherwise → `passed`.

### Approval

The run waits, for as long as it takes, with the notices nobody rejected for. The person can approve, return it with a reason, or cancel. Approving is only for a person, from their own terminal. Returning and cancelling can also be asked for through the MCP server.

`deadflow diff` and the page show the change in the same isolated way: the two versions are copied to a temporary repository and compared there, without the Git configuration of your repository or of your account. In the terminal, color and the pager still work; to choose the pager, use `GIT_PAGER` or `PAGER`, because `core.pager` is not read.

A macOS notification says so, once for each version. A run that is resumed does not repeat it.

### Delivery

- **`merge`**: the approved version stays in the branch `deadflow/ID` of your repository. DeadFlow does not merge it into yours, and says the command that does, with the SHA of the approved commit. If the branch is no longer at that commit, or does not exist, nothing is delivered and [the attempt stops](#stopping-and-resuming).
- **Pull request**: a branch with a single commit that has exactly the approved files, and a pull request into the branch the run started from. DeadFlow does not merge it. More in [Delivery](configuration.md#delivery).

If it is interrupted, resuming finds what was already done and does not repeat it.

## Going back, and limits

| What happens | What follows |
| --- | --- |
| A check fails | The checks after it do not start. If it was in a group, the rest of the group ends. Development gets the reports |
| No check fails, but one is `unverified` | The attempt stops with an error. Resuming repeats only that check |
| One fails and another is `unverified` | It goes back to development |
| The person returns it | It goes back to development with the reason, and the limits start again |
| 3 versions rejected by review or QA | It gives up: `rounds.exhausted` |
| 6 versions in all | It gives up too. A version that only failed the tests counts here, but not among the 3 |

Every new version goes through all the checks again.

Time limits, after which the attempt fails and can be resumed:

| Stage | Limit |
| --- | --- |
| Analysis | 10 minutes or 40 turns |
| Development | 20 minutes or 100 turns |
| Tests | 10 minutes in Swift, 15 in Docker Compose |
| Review | 10 minutes |
| QA | 15 minutes |

There is no limit for the person.

## What the engine guarantees

The flow could have a defect, so the engine checks on its own what matters most:

- A version is delivered only with every required check **and** a person's approval on that same commit.
- A new version makes all the earlier results worthless.
- A result about any version but the current one is refused.
- Returning a version clears its review, its QA and its approval.
- The required checks are declared once, before the first version, and cannot change.
- The agents of a run cannot approve it, return it or integrate it.
- Once integrated, no other result, decision or version is accepted.
- Only one engine can use a log at a time.

## Stopping and resuming

An attempt stops when something technical fails: a model's limit, the network, Docker, a time limit or the engine itself. That does not use up a round. `deadflow resume ID` goes on with a new attempt:

- What was already saved in the log is not repeated.
- The stage that was interrupted starts again from the beginning.
- A review or QA that had finished is not paid for twice, even if the other one was still running.
- A pending approval stays pending.
- If it stopped because the branch `deadflow/ID` was moved or deleted before delivery, put it back at the approved commit first. The error says how. DeadFlow does not move it, because it may hold your work. The approval and the checks still count.
- A pull request found on GitHub is taken as the delivery only if it is open, in the project's repository, between the expected branches and at the exact commit [the log holds](events.md#delivery). Your Git identity and the base branch can have changed since. If it differs, or the branch `deadflow/ID` was moved, the attempt stops and says what does not match: correct it on GitHub and resume.
- If GitHub has that branch or a pull request from it, in any state, and the log does not hold the prepared commit, as in runs from before it was saved, the attempt stops too. DeadFlow does not guess whether they are its own, and leaves them as they are. Finish that delivery by hand and cancel the run. If there is neither, it prepares a new delivery.

A run that ended, whether delivered, given up or cancelled, cannot be resumed.

Cancelling closes the flow's input, waits 0.3 seconds and kills whatever it had started. Docker services are removed by a separate process that survives it.

When a run ends, its worktree is removed. The branch `deadflow/ID` stays only if it is the delivery. Otherwise its versions go to `refs/deadflow/ID`, which `git branch` does not show, so that `deadflow diff` and the page can still compare them. `git update-ref -d refs/deadflow/ID` lets Git drop them.

## Files of a run

Each run has its folder, `~/Library/Caches/DeadFlow/runs/ID`:

| File | What it holds |
| --- | --- |
| `events.jsonl` | [The log](events.md#the-log) |
| `events.jsonl.notified` | The versions the person was already notified about |
| `run.json` | The request, the repository, the starting commit and branch, and the project's flow as it was then |
| `engine.log` | What the engine, the flow and the hook wrote as errors |
| `repo/` | The worktree, on the branch `deadflow/ID`, until the run ends. Runs from before worktrees have a clone, and keep it |
| `git/` | Only while development works: the worktree's `.git`, put back when it ends |
| `out/analysis.json` | The complete analysis, with the plan |
| `out/review-COMMIT.json`, `out/qa-COMMIT.json` | The final verdict of each check |
| `out/feedback-COMMIT.md` | What development was told about a rejected version |
| `out/*.answer.json`, `out/*.events.jsonl`, `out/*.schema.json` | What Codex answered, everything it did, and the format it was asked for |
| `apps/COMMIT/` | The packaged app, in projects that have one |
| `delivery.git` | The repository used to open the pull request, with the commit prepared for it |

Only `events.jsonl` is meant for other programs. The rest can change without notice, and folders not listed here are working space.
