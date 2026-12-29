# Events

Everything a run does is saved as one line in its log. This page describes that log well enough to build a UI on it without reading the code. How a run moves from one stage to the next is in [flow.md](flow.md).

- [The log](#the-log)
- [Fields](#fields)
- [All the events](#all-the-events)
- [Events in detail](#events-in-detail)
- [Reports and notices](#reports-and-notices)
- [Order](#order)
- [State of a run](#state-of-a-run)
- [Following a run](#following-a-run)
- [Answering a run](#answering-a-run)
- [Examples](#examples)

## The log

`~/Library/Caches/DeadFlow/runs/ID/events.jsonl`: one JSON object per line, in UTF-8. `DEADFLOW_RUNS` changes the folder that holds the runs.

- Lines are only added. A saved event never changes.
- Each event is written and synced to disk before anyone is told about it.
- The log is the only source of truth. DeadFlow itself decides the next step by reading it again.
- The last line can be half written. Read up to the last line break and leave the rest for the next read. If the engine died there, it drops that piece when it starts again.
- A wrong line anywhere else, or a gap in `seq`, means the file is damaged, and the engine refuses to go on.

## Fields

Every event has these ten fields, always present and always of the same type:

```ts
type Event = {
  seq: number      // 1, 2, 3… with no gaps
  at_ms: number    // wall clock, milliseconds since 1970
  run: string      // id of the run
  attempt: number  // 1 the first time the engine starts, +1 each time it starts again
  agent_n: number  // the flow's own counter; 0 when the event comes from the engine or the person
  stage: string    // run, analysis, development, tests, review, qa, approval or integration
  by: string       // engine, person, flow, claude or codex
  kind: string     // which event it is
  commit: string   // full hash of the version it is about, or ""
  note: string     // text of the event, or ""
}
```

- Use `seq` as the event's identity and order. The clock can jump, and several events can share an `at_ms`.
- **`attempt` is not the version of the code.** It counts engine starts. Versions are the `commit` events.
- There is no structured data beyond these fields. What is specific to an event is text in `note`, with the format given below.
- Notes from the flow and its agents are cut at 20,000 characters and then end in `[cut here: it was longer]`, on its own line. The reason a person gives is never cut.
- Notes contain text from models and from the project's own output. Treat them as untrusted: escape them, and do not let them run anything.
- Ignore any `kind` you do not know. The engine saves new ones as they come.

`by` says who did it:

| `by` | Who |
| --- | --- |
| `engine` | The engine: starts, ends and cancellations |
| `person` | Whoever approved or returned |
| `flow` | DeadFlow's own steps, with no model: tests, results, delivery |
| `claude` | Analysis and development |
| `codex` | Review and QA |

## All the events

There are 34. "Commit" says whether the event names a version.

| Event | Stage | By | Commit | When |
| --- | --- | --- | --- | --- |
| [`run.created`](#start-and-end) | run | engine | no | First event of every run |
| [`attempt.resumed`](#start-and-end) | run | engine | no | The engine started again on a run that already existed |
| [`attempt.failed`](#start-and-end) | run | engine | no | The attempt stopped before the end. It can be resumed |
| [`run.finished`](#start-and-end) | run | engine | no | Nothing left to do. **It does not mean success** |
| [`run.cancelled`](#start-and-end) | run | engine | no | A person cancelled it |
| [`error`](#start-and-end) | run | flow | no | Why the attempt is about to fail |
| [`stage.started`](#work) | the one that starts | its participant | from tests on | A stage began |
| [`progress`](#work) | the agent's | claude, codex | no | An agent ended its turn: what it used and its doubts |
| [`criteria.frozen`](#analysis) | analysis | flow | no | The acceptance criteria can no longer change |
| [`analysis.done`](#analysis) | analysis | claude | no | Type, size and summary of the request |
| [`flow.required`](#analysis) | analysis | flow | no | The checks this type of request has to pass |
| [`commit`](#work) | development | claude | yes | A new version |
| [`tests.weakened`](#checks) | tests | flow | yes | Existing tests seem to check less. Only if there are any |
| [`tests.passed`](#checks), [`tests.failed`](#checks) | tests | flow | yes | Result of the automated tests |
| [`review.verdict`](#checks) | review | codex | yes | What the reviewer found |
| [`review.passed`](#checks), [`review.failed`](#checks), [`review.unverified`](#checks) | review | flow | yes | Result of the review |
| [`qa.verdict`](#checks) | qa | codex | yes | What the tester found |
| [`qa.passed`](#checks), [`qa.failed`](#checks), [`qa.unverified`](#checks) | qa | flow | yes | Result of QA |
| [`rounds.exhausted`](#work) | development | flow | yes | Too many versions were rejected. A person has to look |
| [`approval.requested`](#approval) | approval | flow | yes | A version waits for a person |
| [`decision.approved`](#approval) | approval | person | yes | The person approved it |
| [`decision.returned`](#approval) | approval | person | yes | The person sent it back, with a reason |
| [`decision.refused`](#approval) | approval | person | yes | The answer was about a version that is not the current one |
| [`integrated`](#delivery) | integration | flow | yes | Delivery is about to start |
| [`merged`](#delivery) | integration | flow | yes | Delivered in the run's own branch |
| [`pull_request.prepared`](#delivery) | integration | flow | yes | The commit for the pull request exists here. Nothing is published yet |
| [`pull_request.opened`](#delivery) | integration | flow | yes | Delivered as a pull request |
| [`integration.refused`](#refusals) | the asker's | the asker | yes | Delivery was asked for without all the evidence |
| [`report.refused`](#refusals) | the asker's | the asker | as sent | The engine did not accept what it was told |

## Events in detail

### Start and end

| Event | `note` |
| --- | --- |
| `run.created` | Empty |
| `attempt.resumed` | `after agent event N`: the last `agent_n` that was saved |
| `attempt.failed` | `the agent stopped without finishing` |
| `run.finished` | Empty |
| `run.cancelled` | Empty |
| `error` | The error, as text: `Error: nobody could verify this commit; resume to try again` |

- **`run.finished` also closes a run that gave up.** It succeeded only if the current version has `merged` or `pull_request.opened`.
- After `run.finished` or `run.cancelled` nothing else is ever added.
- `attempt.resumed` also appears when a person answers a run whose engine was stopped: the engine starts again to take the answer. It does not mean something had failed.
- `error` is normally followed by `attempt.failed`. If the engine itself dies, the log just stops, with neither of them.

### Analysis

| Event | `note` |
| --- | --- |
| `criteria.frozen` | First line: SHA-256 of `out/analysis.json`. Then one line per criterion, `AC-1: text`, `AC-2: text`… |
| `analysis.done` | `TYPE, SIZE: summary`. Type is `bug`, `feature` or `task`; size is `small` or `large` |
| `flow.required` | Checks separated by commas: `tests,review,qa` |

- The number of a criterion is its name for the whole run. Reports and notices use it.
- If the engine dies between `criteria.frozen` and `analysis.done`, the analysis is repeated and there is a second `criteria.frozen`. The last one counts.
- Runs from before 28 December 2026 can lack `criteria.frozen` and `flow.required`.

### Work

| Event | `note` |
| --- | --- |
| `stage.started` | Empty, except in development: `attempt N`, where N is the number of the version it is going to write |
| `progress` | What the turn used, and for development what it was denied and its doubts |
| `commit` | What changed and why, in the developer's words: the body of the commit message |
| `rounds.exhausted` | `3 rounds and 3 commits without passing; a person has to look` |

`stage.started` exists for `analysis`, `development`, `tests`, `review` and `qa`. It carries the commit in the last three. There is none for approval or integration.

`progress` arrives once, when the agent ends, not while it works. Its first line has one of two forms. After it, development can add `; refused: …` (files outside the project it tried to reach) and lines that start with `DOUBT: `.

```text
claude-opus-5-6: 19 turns, 33 s, 54487 new + 67999 cached in, 4202 out
gpt-6.2-sol: 39 s, 35708 new + 130158 cached in, 1468 out, 0 tool calls
```

The numbers after the seconds are tokens.

### Checks

| Event | `note` |
| --- | --- |
| `tests.weakened` | One line per file: `WEAKER TESTS: a.test.ts: 1 fewer assertion` |
| `tests.passed`, `tests.failed` | The report of the tests. Free text that depends on the project: `125 tests passed; app packaged`, or the compiler's output |
| `review.verdict`, `qa.verdict` | `passed: `, `failed: ` or `unverified: `, and then the [report](#reports-and-notices) |
| `review.passed`, `review.failed`, `review.unverified` | Empty. The reasons are in the verdict |
| `qa.passed`, `qa.failed`, `qa.unverified` | Empty. The reasons are in the verdict |

The verdict and the result are two events because they mean different things:

- **The verdict** arrives as soon as that agent ends. Use it to show results live.
- **The result** is what counts for delivery. When checks run at the same time, all their results are saved together once the slowest one ends. In a real run the reviewer's verdict arrived at 183 s and its `review.failed` at 559 s, when QA ended.

`unverified` means the check could not tell. It is not a pass and it does not blame the code.

`tests.weakened` is a warning and rejects nothing by itself. If the files could not be compared, its line says `WEAKER TESTS: they could not be compared: …`.

In rare cases a result has no verdict before it: the engine died after keeping the report in `out/` and before saving the event.

### Approval

| Event | `note` |
| --- | --- |
| `approval.requested` | [Notices](#reports-and-notices) to read before deciding, one per line. Empty if there are none |
| `decision.approved` | Empty |
| `decision.returned` | The person's reason, complete. It can have several lines |
| `decision.refused` | `not the current commit`. Its `commit` is the one the answer was about |

### Delivery

| Event | `note` |
| --- | --- |
| `integrated` | Empty |
| `merged` | `the branch deadflow/ID`. In runs from before worktrees, `main of the working copy only` |
| `pull_request.prepared` | Full SHA of the commit to publish, which is not the approved one: that is its `commit` |
| `pull_request.opened` | URL of the pull request |

**`integrated` is an intention, not a result.** It is saved before anything is touched, so an interrupted delivery can be continued. Wait for `merged` or `pull_request.opened` to say it was delivered. `merged` confirms that the branch was at the approved commit, its `commit`, just before it was saved; the branch can move later. Runs from before worktrees, and those delivered before this was checked, do not confirm it. The pull request is only open: DeadFlow does not merge it, and nothing in the log says when someone does.

`pull_request.prepared` does not confirm a delivery either. It is saved once and synced to disk before the branch is published, and resuming [compares GitHub with it](flow.md#stopping-and-resuming). Runs from before 29 December 2026 can lack it, even with `pull_request.opened`.

### Refusals

The engine checks what the flow tells it. What it does not accept is saved as a refusal, with the `stage`, `by` and `commit` of whoever asked.

| Event | `note` | Cause |
| --- | --- | --- |
| `integration.refused` | `missing evidence for this commit` | Some required check, or the approval, is missing on that version |
| `report.refused` | `not a flow: …` | The list of required checks has a name that does not exist |
| `report.refused` | `an agent cannot decide this` | Something other than a person tried to approve, return or integrate |
| `report.refused` | `stale or out of order: KIND` | The fact was about an old version, or could not happen at that point |

A normal run has none. If one appears it is a defect in DeadFlow, and `error` and `attempt.failed` follow.

## Reports and notices

A verdict is the result, a colon and a space, and the report, whose first item is on that same line. Remove `^\w+: ` first and then read it line by line. Each item takes one line, and its prefix says what it is. They come in this order:

| Prefix | Meaning | Sends it back |
| --- | --- | --- |
| `FINDING: (REACH, HARM) …` | A defect that is everyday or serious | Yes, unless the verdict is `unverified` |
| `NEARBY: (unusual, minor) …` | A defect that is both unusual and minor | No |
| `NOT MET: AC-n: …` | That criterion fails, and how | Yes, unless the verdict is `unverified` |
| `NOT SEEN: AC-n: …` | That criterion could not be checked, and why | No. In QA it makes the verdict `unverified` |
| `NEARBY: …` | Something noticed outside the request, or that could not be verified | No |
| `MET: AC-n: …` | That criterion holds, and how it was seen | No |
| `SEEN: …` | Other evidence | No |

REACH is `everyday` or `unusual`; HARM is `serious` or `minor`.

Two verdicts look different:

- QA that could not start because the code does not run: `failed: FINDING: …`, without reach or harm.
- QA whose own actions cannot be trusted: `unverified: REASON. It had answered passed.`, and then its report. That first line has no prefix, and the criteria are not listed.

A project can write its texts in another language. The prefixes are always these.

The note of `approval.requested` gathers what nobody rejected but the person should know, with no repeats:

| Line | Where it comes from |
| --- | --- |
| `NOBODY SAW IT MET: AC-n: …` | A criterion that neither review nor QA answered as met |
| `WEAKER TESTS: …` | `tests.weakened` of this version |
| `NEARBY: …` | The verdicts of this version |
| `FINDING: …` | An `unverified` verdict of this version |
| `EARLIER VERSION d2df2f3b, qa: NEARBY: …` | The same two, from an earlier version. A new version does not answer them, so they stay |

## Order

This is the shape of a run that goes well. `( … )` can be missing, and `*` repeats.

```text
run.created
stage.started analysis → (progress) → criteria.frozen → analysis.done → flow.required
  * stage.started development → (progress) → commit
    (tests.weakened)
    stage.started tests → tests.passed
    stage.started review → (progress) → review.verdict → review.passed
    stage.started qa → (progress) → qa.verdict → qa.passed
    approval.requested
decision.approved → integrated → merged | pull_request.prepared → pull_request.opened → run.finished
```

The checks and their order depend on the project and on the type of request. The ones above are the usual ones for a bug. If the project groups review and QA, both start together, their verdicts come in any order, and then their results come together.

What you can rely on:

- `run.created` is always the first event, and appears once.
- `analysis.done` always comes after `criteria.frozen` in runs that have it.
- A check's events always name a commit that was already saved.
- **Facts about an old version are worth nothing.** The current version is the last `commit`. Always compare an event's `commit` with it.
- `integrated` needs `decision.approved` and every check in `flow.required` on that same version.

What you cannot assume:

- That each `stage.started` has an end. An interrupted stage starts again and leaves two.
- That a stage happens once. There is one round per version.
- That stages do not overlap. A project can have review and QA run at the same time.
- That a decision comes right after `approval.requested`. It can take days and other attempts.

## State of a run

The engine does not save a state: it comes from the log. This is how the `deadflow` command works it out. The first row that matches wins, and "current" is the last `commit`.

| State | When |
| --- | --- |
| `cancelled` | The last event is `run.cancelled` |
| `done` | The last event is `run.finished`, and the current version has `merged` or `pull_request.opened` |
| `gave_up` | The last event is `run.finished`, without them |
| `waiting_for_person` | The current version has `approval.requested`, and neither `decision.approved` nor `decision.returned` |
| `working` | None of the above, and its engine is alive |
| `stopped` | None of the above, and there is no engine |

The log cannot tell the last two apart, because a dead engine writes nothing. The engine keeps the log open while it lives, so this prints something only if there is one:

```sh
lsof -t -a -c deadflow -- ~/Library/Caches/DeadFlow/runs/ID/events.jsonl
```

A run can wait for a person with its engine stopped, and it loses nothing.

## Following a run

There are two ways, and both read the log. `viewer/board.ts` is a working example: it turns a log into versions and stages.

**From outside.** Read `events.jsonl` whenever it grows. Keep the last `seq` you showed and go on from there. It needs nothing from DeadFlow, works on finished runs, and is the simplest choice for a separate app.

**With a hook.** `DEADFLOW_HOOK` holds the path of a script. It has to be set for whoever starts the engine. The engine runs `node SCRIPT LOG` and writes the `seq` of each new event to its input, one per line. Without it the hook is `agents/notify.ts`, so setting another replaces DeadFlow's own notifications.

- The number only means "look". Read the log to know what happened.
- A notification can be lost if the script is slow to read. The engine never waits for it, and a hook that fails does not affect the run.
- It starts again with each attempt, so it has to catch up from the log when it opens.
- Its output is discarded, and its errors go to the run's `engine.log`.
- When the attempt ends its input is closed. It has one second to finish before it is killed.
- It cannot change the run.

This hook shows every event exactly once per attempt. A UI would send them somewhere instead of printing them:

```ts
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const log = process.argv[2]
let last = 0
function catchUp() {
  // What follows the last line break is still being written.
  for (const line of readFileSync(log, 'utf8').split('\n').slice(0, -1).slice(last)) {
    const event = JSON.parse(line)
    console.error(event.seq, event.stage, event.kind, event.commit.slice(0, 8))
    last = event.seq
  }
}
catchUp()
createInterface({ input: process.stdin }).on('line', catchUp).on('close', catchUp)
```

## Answering a run

Hooks only watch. A person answers with `deadflow approve`, `deadflow return` or `deadflow cancel`. The commands check that the version is still the one the person saw, start the engine if it was stopped, and wait for the answer to be saved. A UI can call `return` and `cancel`. `approve` asks for a yes in a terminal, so a UI can only show the command for the person to run.

Underneath, each answer is a file next to the log, which the engine looks for about every 20 ms:

| File | Content | Event |
| --- | --- | --- |
| `events.jsonl.approve` | The full commit | `decision.approved` or `decision.refused` |
| `events.jsonl.return` | The full commit on the first line, the reason on the rest | `decision.returned` or `decision.refused` |
| `events.jsonl.cancel` | Empty | `run.cancelled` |

A UI with its own approve button would write these files. It has to:

- Write to another name and rename it, so the engine never reads half a file.
- Offer the decision only after `approval.requested`, and send the commit of that event. The engine compares the commit, but accepts an answer about the current version even while its checks are still running.
- Wait for the event before saying it was done. If the engine is stopped nobody reads the file until `deadflow resume ID`.
- Approve only when a person asks for it. Agents never approve, which is why the MCP server has no tool for it.

## Examples

### A real run that ends in a pull request

A bug in a chat service: 37 events and two versions. The time is counted from the start, and the notes are shortened. It is from before criteria were frozen, and its project ran review and QA at the same time.

| Time | `seq` | Event | What happened |
| --- | --- | --- | --- |
| 0:00 | 1–2 | `run.created`, `stage.started` | Analysis begins |
| 0:34 | 3–6 | `progress`, `analysis.done`, `flow.required`, `stage.started` | `bug, small: Echo client_message_id…`; needs `tests,review,qa`; development begins |
| 1:10 | 7–9 | `progress`, `commit` d2df2f3b, `stage.started` | First version; tests begin |
| 2:22 | 10–12 | `tests.passed`, `stage.started` ×2 | Review and QA begin at the same time |
| 3:03 | 13–14 | `progress`, `review.verdict` | `failed: FINDING: (everyday, serious) …`. QA goes on |
| 9:19 | 15–19 | `progress`, `qa.verdict`, `review.failed`, `qa.unverified`, `stage.started` | QA could not see everything. Both results are saved, and it goes back to development |
| 10:52 | 20–22 | `progress`, `commit` e5c3cefb, `stage.started` | Second version |
| 12:03 | 23–25 | `tests.passed`, `stage.started` ×2 | Review and QA again |
| 12:47 | 26–27 | `progress`, `review.verdict` | `passed: …` |
| 17:17 | 28–32 | `progress`, `qa.verdict`, `review.passed`, `qa.passed`, `approval.requested` | Waits for the person |
| 19:35 | 33 | `attempt.resumed` | The engine starts again: from here on, `attempt` is 2 |
| 8:29:52 | 34–35 | `decision.approved`, `integrated` | The person approves |
| 8:29:59 | 36–37 | `pull_request.opened`, `run.finished` | Delivered |

### A complete log

The next examples come from real engines with simulated agents, so their notes are short. `A` stands where a real run says `claude`, and `B` where it says `codex`. Each line shows `seq`, `attempt`, `agent_n`, stage, by, kind, commit and note.

Here the first version drops an assertion, the person returns it, then answers about the old version by mistake, and finally approves the new one:

```text
 1 1  0 run         engine run.created
 2 1  1 analysis    A      stage.started
 3 1  2 analysis    flow   criteria.frozen             97f50604…⏎AC-1: the list keeps its position⏎AC-2: an empty list says so
 4 1  3 analysis    A      analysis.done               bug, small: Fix it
 5 1  4 analysis    flow   flow.required               tests,review,qa
 6 1  5 development A      stage.started               attempt 1
 7 1  6 development A      commit             22961d53 done
 8 1  7 tests       flow   tests.weakened     22961d53 WEAKER TESTS: a.test.ts: 1 fewer assertion
 9 1  8 tests       flow   stage.started      22961d53
10 1  9 tests       flow   tests.passed       22961d53 tests say passed
11 1 10 review      B      stage.started      22961d53
12 1 11 qa          B      stage.started      22961d53
13 1 12 review      B      review.verdict     22961d53 passed: MET: AC-1: read
14 1 13 qa          B      qa.verdict         22961d53 passed: MET: AC-1: tried it⏎SEEN: the list
15 1 14 review      flow   review.passed      22961d53
16 1 15 qa          flow   qa.passed          22961d53
17 1 16 approval    flow   approval.requested 22961d53 NOBODY SAW IT MET: AC-2: an empty list says so⏎WEAKER TESTS: a.test.ts: 1 fewer assertion
18 1  0 approval    person decision.returned  22961d53 the list still jumps
19 1 17 development A      stage.started               attempt 2
20 1 18 development A      commit             99d9986f done
                           … 21 to 30: the same checks, on 99d9986f
31 1  0 approval    person decision.refused   22961d53 not the current commit
32 1  0 approval    person decision.approved  99d9986f
33 1 29 integration flow   integrated         99d9986f
34 1 30 integration flow   merged             99d9986f main of the working copy only
35 1  0 run         engine run.finished
```

Line 17 as it is in the file:

```json
{"seq":17,"at_ms":1798463859014,"run":"ry7ay2bi","attempt":1,"agent_n":16,"stage":"approval","by":"flow","kind":"approval.requested","commit":"22961d534337eef6fed6c8bcdc5b8078b02c207b","note":"NOBODY SAW IT MET: AC-2: an empty list says so\nWEAKER TESTS: a.test.ts: 1 fewer assertion"}
```

### Nobody could verify it, and it is resumed

Only the check that could not tell is repeated:

```text
13 1 12 qa          B      qa.verdict         ae53de0f unverified: qa says unverified
14 1 13 review      flow   review.passed      ae53de0f
15 1 14 qa          flow   qa.unverified      ae53de0f
16 1 15 run         flow   error                       Error: nobody could verify this commit; resume to try again
17 1  0 run         engine attempt.failed              the agent stopped without finishing
18 2  0 run         engine attempt.resumed             after agent event 15
19 2 16 qa          B      stage.started      ae53de0f
20 2 17 qa          B      qa.verdict         ae53de0f passed: qa says passed
21 2 18 qa          flow   qa.passed          ae53de0f
22 2 19 approval    flow   approval.requested ae53de0f
```

### It gives up

After the third rejected version. The last event is `run.finished`, but nothing was delivered:

```text
34 1 33 review      flow   review.failed      527c9c55
35 1 34 qa          flow   qa.passed          527c9c55
36 1 35 development flow   rounds.exhausted   527c9c55 3 rounds and 3 commits without passing; a person has to look
37 1  0 run         engine run.finished
```

### What the engine refuses

From an agent written to break the rules. The kind that does not exist is saved as it came:

```text
2 1 1 work simulated report.refused         not a flow: tests,deploy
3 1 2 work simulated commit              c1
4 1 3 work simulated integration.refused c1 missing evidence for this commit
5 1 4 work simulated report.refused      c1 an agent cannot decide this
6 1 5 work simulated report.refused      c0 stale or out of order: tests.passed
7 1 6 work simulated made.up             c1 kept
```
