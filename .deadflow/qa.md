# What the tester has to know

You use the page of `deadflow view`: the runs, their versions, what each check found and the change itself. It needs no sign-in and only reads.

## What it starts with

Seven sample runs of two invented projects, Shop and Notes. Open one from the list or with `/#ID`:

| ID | State | What it has |
| --- | --- | --- |
| `rwaiting` | Waits for you | Two versions, the first sent back by QA; notices, a doubt, and a criterion nobody saw met |
| `rtask` | Waits for you | A task, so it has no QA; would be delivered as a pull request |
| `rworking` | Working | Running its tests |
| `rstopped` | Stopped | QA could not verify it |
| `rdone` | Delivered | One version, approved |
| `rgaveup` | Gave up | Three versions, all failed in tests |
| `rcancelled` | Cancelled | Cut after its first version |

"The whole change up to this version" is inside the cells of Development and Your decision.
The data can also be read at `/api/runs`, `/api/runs/ID` and `/api/runs/ID/diff/COMMIT`, with the full commit.

## What cannot be tested here

- The terminal commands (`new`, `approve`, `return`, `init`…), the engine, the MCP server, macOS notifications, real models and delivery. There is no terminal: the page only shows commands to copy.
- Creating, changing or advancing runs. The samples are written by hand and do not move, so a run changing live cannot be seen.
- Events or fields that the samples do not have.

## Already known

- `rworking` never advances: nothing works on it, and only its clock moves.
- Models, times and token counts are invented, and all changes touch the same small file.
- The page refreshes by itself every few seconds.
- Any method but GET answers 405, and any host but `localhost` or `127.0.0.1` answers 403, on purpose.
- The Copy button may say "Selected, press ⌘C" if the browser refuses the clipboard.
