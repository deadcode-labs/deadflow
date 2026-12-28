# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

The file map, the contracts to preserve and the full verification commands are in AGENTS.md, imported above. Below is only what it does not cover.

## Running a single test

From the root:

```sh
(cd core && blood test -k "torn last line")   # by text in the name; --list shows them all
node --test --test-timeout=60000 --test-name-pattern='rounds run out' agents/test/flow.test.ts
node --test --test-timeout=60000 --test-name-pattern='second engine' core/test/engine.test.ts
```

- `blood test` reuses cached verdicts (`cached=1` in its output). `BLOOD_NO_VERDICT_CACHE=1` forces a real run.
- The `flow`, `cli`, `mcp`, `deliver` and `engine` tests launch the compiled `core/build/deadflow`. A change in `core/*.blood` that was not rebuilt is not being tested.
- `agents/test/fake.ts` replaces every model, compiler and app. `FAKE` lists the results of each call in order: `FAKE="tests:failed,review:failed,qa:unverified"`; whatever is not listed passes. Each call is written to `calls.txt` in the run's folder, so a test can check what was repeated.

## How the engine and the flow talk

This takes reading `core/main.blood`, `agents/flow.ts` and `agents/run.ts` together:

1. `run.ts` (`create`, `start`) makes the worktree and `run.json`, and launches the engine with the log, the hook and `flow.ts`. The engine launches the last two as child processes.
2. **The stdout of `flow.ts` is the protocol**: one JSON report per line, with a consecutive `n`. A stray `console.log` in the flow or in anything it imports breaks the run. Diagnostics go to stderr, which ends up in `engine.log` when the engine is detached.
3. The engine passes each report through `fact_of` and `Gate.apply`, saves it and only then tells the hook. `emit` in `flow.ts` waits until it reads its own `n` in `events.jsonl`, and returns the `kind` that was saved. That can be a refusal (`report.refused`, `integration.refused`), so steps the gate can refuse use `accepted`, which throws.
4. The person's answers do not go through the flow. `answer` in `run.ts` leaves `events.jsonl.approve`, `.return` or `.cancel` next to the log, written with a rename, and the engine polls for them.
5. When the engine closes the flow's stdin, the flow and everything it launched must end. That is what `Context.signal` is for: pass it to any new process or model call.

`step()` in `flow.ts` keeps no state: it reads the whole log, does the next missing thing and returns. A new step has to be recognizable as done from the log or from a file in `out/`, or resuming will repeat it.

`Parts` in `flow.ts` is the boundary with the outside world. `real.ts` implements it with models and tools, and `fake.ts` for the tests. A change to that interface has to be made in both.

## Changes that span several files

- **An event the gate must take into account**: `Fact` and `Gate.apply` in `gate.blood`, `fact_of` in `main.blood`, the model in `tests.blood` (it keeps its own record on purpose, so it does not trust the gate), the emission in `flow.ts` and `docs/events.md`. Events without a fact are saved as they come and need no engine change.
- **A key in `.deadflow/flow.json`**: the `Project` type and the strict schema in `project.ts` (unknown keys are rejected), its use in `kinds.ts` or in the prompts of `real.ts`, and `docs/configuration.md`.

TypeScript runs directly in Node, with no build step. Use only syntax that can be erased (no `enum`, `namespace` or parameter properties) and import with the `.ts` extension.
