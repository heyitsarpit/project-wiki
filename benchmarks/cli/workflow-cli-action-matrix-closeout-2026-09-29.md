# CLI action matrix closeout — 2026-09-29

## Status

The action matrix is closed as **validated, timing unmeasured**. The performance ledger records 310/310 cases as validated and independently reviewed. No matched pre-/post-snapshot timing samples were recoverable, and no benchmark process was active at closeout.

This closeout was audited at detached worktree `HEAD` `6e18569`, matching local `main`. That is the audit checkout only; it is not presented as either timed revision. The action matrix's exact baseline and candidate commits are not recorded in the recoverable artifacts.

## Recovery evidence

- The committed `benchmarks/cli` inventory has no action-matrix result JSON, CSV, or report containing the 310-case timing run.
- `git show e58eca0:performance.md` records the earlier 215/215 in-progress row; `git show 6e18569:performance.md` records the later 310/310 row with timing marked as running. Neither records timed revisions, measurements, output captures, or a sampling method.
- The in-repository recovery inventory used `git status`, `git log -- performance.md`, `rg --files benchmarks/cli`, and text searches for `action matrix`, `310/310`, `pre-snapshot`, `post-snapshot`, and paired timing references across `benchmarks`, `scripts`, and `performance.md`.
- The available reusable CLI runners are `scripts/bench/cli/measure-workflow-cli.mjs` and `scripts/bench/cli/compare-workflow-cli.mjs`. Their presence does not supply the missing run output or prove that this action matrix used them.
- A separate matched snapshot-reuse benchmark is present in [its report](workflow-proposed-snapshot-reuse-2026-09-29.md) and its cold/reuse JSON files. It times four formatter routes with 20 measured samples per route on a fixed 69-file fixture. It is already represented by its own ledger row and is not evidence for the 310-case matrix.

## Measurement record

| Field | Recoverable value |
| --- | --- |
| Validated cases | 310/310; independently reviewed, as recorded in `performance.md` |
| Timed baseline / candidate commits | Not recorded |
| Before / after measurements | Not recovered |
| Raw speedup | Not measured |
| Sample method and count | Not recorded |
| Timing output parity evidence | Not recovered in the benchmark artifact inventory |

No speedup, including a 10× claim, is made for this action matrix. The closeout records the evidence gap instead of deriving timing data from the separate four-route benchmark.
