# Performance architecture

Status: decided 2026-11-13 on branch `perf-architecture`, from four code-reading explorations and
the baselines in the benchmark notes. All millisecond figures below are estimates until a hillclimb
step measures them.

## Decision

Keep the current shape, one single-writer workspace with versioned snapshots behind a per-repository
daemon, and stop doing whole-repository work on paths that should cost one file. No rewrite, no new
language, no worker threads. Three changes of kind, in this order:

1. **Read only the records folder.** Specs live in `wiki/specs/` and nothing outside `wiki/` is
   scanned or watched. This removes the dominant cost (a 50,000-file walk) from every path.
2. **Make the daemon incremental and honest.** Every edit, saved or unsaved, costs one file plus its
   impact set, and every read sees the edit that preceded it.
3. **Make a one-shot CLI start and check cheaply.** Lazy-load what a read command does not use,
   remove redundant passes, and only then consider a persistent parse cache or a daemon-served
   `check`.

## Targets (p95, warm unless stated)

| Path | Now | Target |
| --- | --- | --- |
| Editor hover or definition, warm | 0.3 ms | at most 10 ms |
| Editor hover or definition right after an edit | about 950 ms | at most 20 ms |
| First hover or definition after start | about 1,000 ms | at most 100 ms |
| Daemon start to ready, watcher on | about 2,000 ms | at most 500 ms |
| Daemon `check`, warm | about 800 ms | at most 20 ms |
| CLI `wk check`, small repo | about 165 ms | at most 90 ms |
| CLI `wk check`, flow-state | about 1,050 ms | at most 150 ms |
| CLI `wk --help` | 24 ms | unchanged |
| Daemon memory, idle | about 500 MB | at most 150 MB |

## Findings that shape the order

- Daemon: every editor request after an unsaved change does a full re-read and a full check,
  because the checked cache is cleared per change (`src/specd-editor.ts`). The watcher path is
  already incremental (`updateFilesNow`).
- Daemon: startup captures the repository twice and validates it twice.
- Daemon: queries that do not wait on the serial queue answer from the state before an edit, because
  the 25 ms watcher debounce sits outside the queue.
- Daemon: the incremental update path drops config, link-target, skill-pin and prose-reference
  diagnostics, so incremental results can differ from a full check. No test compares them.
- Editor adapter: no debounce or cancellation; hover queues behind analyses on the same socket;
  keystrokes send the whole document.
- CLI: Langium and about 170 external modules load for every non-help command, the Effect schemas
  (about 180) build eagerly, and the prose-link text is rescanned four times per check.

## Order of work

Each step is a hillclimb step: change one thing, run the benchmark for the affected path and the full
test suite, keep it only if the number improves and nothing regresses.

1. Correctness first, because later steps rely on it: incremental result parity with a full check
   (carry repository diagnostics through updates, add prose references to the incremental validator),
   with a differential fuzz test over random edit traces; a read barrier that flushes the pending
   watcher event before a read; `version` as a plain field instead of a materialized snapshot.
2. Daemon cost: one capture and one validation pass at open; reconcile by stat signature instead of
   re-reading every file; seed the editor cache from the workspace snapshot and coalesce refreshes.
3. Editor path: overlay-aware incremental check per keystroke (reuse `updateRepositoryWithSourceSnapshot`),
   adapter debounce and cancellation, retry once on a version mismatch, a priority lane for hover and
   definition if tails remain.
4. CLI: V8 compile cache; lazy-load write, repair and daemon-client modules; lazy Langium with a clean
   input fast path guarded by differential fuzzing; one prose-link pass; hoisted regexes; bounded
   parallel reads; memoized git pin checks.
5. Only if targets are still missed: persistent per-file parse cache (content-hash keyed, verify
   mode), then a daemon-served `check`.

Rejected for now: worker threads (start-up cost equals the work saved), a snapshot or single
executable (the `wk` symlink cannot pass flags), a rewrite in another language (the lookup is already
sub-millisecond; the cost was work volume).

## Risks

- Incremental versus full divergence is the main risk; the differential fuzz test is the control.
- Any cache must never change a result; keep a verify mode that recomputes and compares.
- Parser fast path must reproduce lexer diagnostics exactly or fall back.
