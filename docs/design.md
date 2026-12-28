# Design

Why DeadFlow is built this way, and what is missing. What it does today is in [flow.md](flow.md).

## The question it answers

DeadFlow is an experiment. It is worth continuing if an agent solves a request without anyone choosing the files for it, another one finds defects by using the result, and an external UI can follow everything. It is worth dropping if QA approves broken things, or if checking the result costs more than making the change.

So the engine has no interface, and exposes [events](events.md) so that one can be built on top. The page that `deadflow view` opens is built that way: it reads the log like any other program would.

## Decisions

**The engine is separate from the agents.** The engine, in Blood, saves the events, takes the person's answers and refuses what lacks evidence. The agents, in TypeScript, run as another process and talk to it with lines of JSON. A defect in the flow cannot deliver something that was not checked. If Blood stops being a good choice, only the engine has to be rewritten, with the same contract.

**The log is the only state.** The flow reads the whole log, does the next missing thing and reads it again. Resuming after a crash is the same as going on.

**Each run works in a worktree, not in a clone.** The versions are in the person's repository from the start, without copying its history or having to fetch them. The agent that develops can only write in the worktree and cannot run commands, and Git is used there only after putting its `.git` back. The tests run on plain files, without Git. The merge into the person's branch is left to them, because they may have it open with changes.

**Evidence belongs to a commit.** Tests, review, QA and approval name the version they are about. A new version starts without any. The rule is small enough to check in every state of its model, which `core/tests.blood` does.

**No model approves its own work.** Claude develops, and Codex reviews and tests. Every delivery waits for a person, whatever the type of request.

**Reviewing and using are different checks.** The reviewer reads the code. The tester uses the result without seeing it, and finds things that reading does not show.

**QA goes after the review.** It is the slowest check: in real runs of a chat service, 3 to 7 minutes against less than 2 for the review. Running both at once made every rejected version pay for both. The price is that a version that passes takes as long as the review more, and that what only QA would see comes out one version later. A project can still [run them together](configuration.md#flowjson).

**Agents describe, the code decides.** A reviewer that can only say "passes" or "fails" never ends, because there is always one more rare case. Agents say how common and how harmful each defect is, and a [fixed rule](flow.md#how-a-verdict-is-reached) works out the result. What is both unusual and minor does not stop the work: the person reads it before approving. That classification varies between runs, so those notices matter.

**The criteria are frozen.** They are numbered when analysis ends, and review and QA answer for each one. If nobody saw one met, the person is told.

**Weaker tests are a warning.** The existing tests are compared with those of the starting point. The comparison can be wrong both ways, and does not see an expected value that changed, so it rejects nothing by itself.

**"Could not verify" is not a pass.** It does not blame the code either: the attempt stops, and resuming repeats that check.

**A technical failure does not use up a round.** A model's limit or a network error says nothing about the code.

**The project describes itself.** Its configuration is committed with its code and read from the starting commit, so an agent cannot change how it is judged.

**A model can write the configuration, but not settle it.** `deadflow init` proves it by running it, fixes the checks and the delivery in code, and leaves the commit to a person. Whatever says how the work is judged is read by someone first.

**The project chooses its QA tool.** DeadFlow prepares the result and hands it to an MCP server. Fingertip and Kymo are the same kind of data that a project can [declare for another](configuration.md#another-tool-for-qa). With the ones it brings, DeadFlow also checks in the calls that the tester used this result and no other. With another it can only check that something was done. A project whose product is itself such a server can hand over its own version, next to the one that drives its window.

**Hooks only watch.** If one fails or is slow, the run goes on. Answers come in through another way.

## Known limits

- Two runs at once start from their own commit and do not know about each other. If they change the same code, the conflict appears when the second one is merged.
- A process that leaves the agent's group survives cancelling.
- If the engine dies suddenly and an agent ignores the closing of its input, that agent can be left running.
- Recovery was tested by killing the engine, not by cutting the power.
- Codex can read the whole disk while it reviews, although it cannot write.
- The notification that a run waits is sent once, and nothing checks that it was seen. macOS files it without showing it during a Focus, or while the screen is mirrored or shared unless its settings allow it. It appears under Script Editor's name, because `osascript` sends it.
- The browser that tests a website is held to this Mac, not to one port, so a page can reach other services on it. A tester that opens another address cannot pass the version.
- An iOS app under test has the Mac's network, because the simulator does.
- The network of the sandbox is all or nothing. WebKit connects from processes of its own, and only when the program that started them can use the whole network.
- A QA tool declared by a project runs with the person's permissions.
- Asking for a yes in a terminal does not stop an agent that imitates one.
- Claude cannot compile while it develops, so a compilation error costs a version.
- The comparison of tests has been tried in real runs only where no test got weaker. Its notices have been tested only with simulated agents.
- A service that starts and answers, but with a part of it not working, is blamed on the version. In one real run QA rejected a version for not delivering messages, and had seen them delivered by the previous one, with the same source code.

## Not done yet

- **Large features**: a plan divided in parts, approved by a person before development. Today the size is noted and changes nothing.
- **Questions during a run**: waiting for an answer when a product decision changes the result.
- **QA of games**: a project can declare [its own tool](configuration.md#another-tool-for-qa), but DeadFlow brings none.
- **More kinds of delivery**: a build or a deployment, and a release step.
- **A read-only 3D viewer** that shows the state of a run. Approving, returning and cancelling would stay outside it.
