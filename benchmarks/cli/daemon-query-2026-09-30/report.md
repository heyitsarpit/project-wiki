# CLI daemon query reuse on current main

**All nine named daemon routes pass their predeclared gates.** Application parent is `889d0f22f3cb2ac79a28fb59ab95c045a97b5196`. No Effect-bundle candidate, older paper-cut stack, or deferred formatter source is included. Single CLI/stdin list, show and next use optional `query/execute`; `query.batch` daemon reuse remains deferred.

## Matched results

Arithmetic p50 / nearest-rank p95 in milliseconds. Each row has 18 measured triads, three complete six-order cycles and actual **6/6/6 positions for each variant**. Two warmups per variant per route are excluded. Paired ratio is median parent one-shot / candidate daemon within each triad.

| Named route             | Parent one-shot p50/p95 | Candidate fallback p50/p95 | Candidate daemon p50/p95 | Paired ratio | Faster pairs | Gate |
| ----------------------- | ----------------------: | -------------------------: | -----------------------: | -----------: | -----------: | ---- |
| `query-list-task-json`  |         272.242/299.648 |            274.060/322.686 |          187.215/193.107 |      1.4742× |        18/18 | PASS |
| `query-list-task-text`  |         273.618/284.693 |            274.460/279.838 |          185.087/191.613 |      1.4810× |        18/18 | PASS |
| `query-list-task-stdin` |         273.046/322.724 |            273.849/287.071 |          185.142/216.272 |      1.4798× |        18/18 | PASS |
| `query-show-task-json`  |         267.511/279.397 |            268.558/298.530 |          166.269/174.712 |      1.6042× |        18/18 | PASS |
| `query-show-task-text`  |         266.467/297.577 |            269.064/288.880 |          165.482/195.637 |      1.6111× |        18/18 | PASS |
| `query-show-task-stdin` |         263.262/266.401 |            263.876/269.819 |          162.429/168.865 |      1.6125× |        18/18 | PASS |
| `query-next-json`       |         290.980/318.915 |            291.194/317.491 |          178.311/186.400 |      1.6239× |        18/18 | PASS |
| `query-next-text`       |         277.972/312.863 |            279.311/327.030 |          171.177/181.592 |      1.6218× |        18/18 | PASS |
| `query-next-stdin`      |         270.087/296.249 |            271.587/279.983 |          166.440/171.197 |      1.6343× |        18/18 | PASS |

The daemon p95 is lower than both one-shot controls for every route. Every first/second nine-pair half has median paired gain ≥1.05 against both controls, and every route is faster in 18/18 pairs against both controls. Do not sum route ratios or claim a composite 10×. Candidate fallback is a separate control: its p50 remains close to parent one-shot, and four fallback p95 tails exceed their parent tails. This does not establish an absent-daemon performance improvement. At 18 samples, nearest-rank p95 is the observed maximum; more sampling would characterize rare cold-path tails.

## Exact parity and measurement boundary

All **162 measured triads / 486 measured invocations**, plus 54 excluded warmups, match full stdout/stderr after replacing only each known temporary repository root, expected exit 0, no signal, complete 69-file inventory hashes, and independent full `checkRepository` results `{ok:true,diagnostics:[]}`. Every file is unchanged. Raw records retain full output, exact argv/stdin, positions, inventories and checker results. The pinned fixture has 69 files / 25,746 lines / 1,025 tasks, with the same `@task.BenchEpic000.T0003` show target as the repository runner. Fixture archive and measured inventory identities are in [metadata](metadata.json).

Timing is fresh packed Node CLI spawn through process close: module loading, IPC initialization, one source-inventory/content reconciliation, query projection and output are included. Fixture copies, standalone production watching-daemon startup/indexing, inventories and independent checks are excluded. The daemon stays running across routes; each route has two explicit warmups. The fallback root has no daemon. The parent is freshly built from exact `889d0f2`; candidate source/config and packed/library file hashes were captured at pre-commit HEAD `889d0f2` with the working patch, and match the source/build bytes offered in this slice. This is not an old-stack or historical `28c6ebe` comparison.

Run bounds: 2026-09-30T10:35:55.031Z to 2026-09-30T10:38:43.202Z. Node v24.21.0, darwin arm64, Apple M4 Pro. No platform portability or minimum-supported-Node claim.

## Correctness and implementation

The original `getCheckedRepositorySnapshot().result` could claim success after an invalidating update because the incremental validator returned `[]` when minting the checked handle. The public regression first failed with `{ok:true,diagnostics:[]}` versus the fresh `UNRESOLVED_PLAN_OBJECT_REFERENCE` diagnostic ([red](verification/invalidating-red.log)). Updated handles now contain all incremental semantic diagnostics; change views merge only `spec.index` diagnostics to avoid duplicates. The serialized reconciliation barrier captures one immutable checked handle and its matching version before query projection. Required source-byte and index reads remain.

`query/execute` admits only version-1 single-query envelopes bound to the daemon canonical root, validates query constraints, and uses the existing `executeWorkflowQueryAgainstChecked` and `queryResultForExecution` projections. The result carries the captured workspace version. CLI rendering, filters, task order, trees, readiness, progress and error mapping stay shared. Capability negotiation is additive: older compatible v1 daemons without the query method use one-shot; protocol/transport/response mismatches fall back. The CLI neither starts nor shuts down a daemon for queries. Single stdin request IDs and original root presentation are preserved. Batch uses the unchanged one-shot one-snapshot service.

RPC tracer test first failed on the missing method ([red](verification/rpc-red.log)); the CLI reuse test first failed by invoking one-shot fallback ([red](verification/cli-red.log)). Current focused suite is **123/123 green across ten files** ([log](verification/complete-focused.log)), covering workspace updates, RPC lifecycle, query protocol/batch, startup/builtins, query metadata, general CLI and editor-cache behavior. Real CLI tests cover 22 text/JSON cases, three single stdin queries, batch parity, immediate fresh/invalid edits, no daemon, older compatible daemon, protocol mismatch and transport failure. Native parent/candidate install, prepack and build pass; focused source/test/runner lint and formatting pass. No full global suite or VS Code Host run is claimed.

The inherited fake compatible-daemon test failed identically on unchanged parent ([reproduction](verification/inherited-parent.log)); its fixture advertised only check/health and omitted currently required editor capabilities/notifications. This slice corrects that fixture metadata without weakening production protocol checks, and also tests missing query capability fallback. Verification logs strip trailing whitespace only; original temporary logs remain outside the commit. Raw measurements/profiles are unchanged.

## Directional client-process profile

One packed parent and one packed daemon-present CLI profile were captured **after** matched sampling and are excluded from latency statistics. Parent discovery inclusive CPU samples are 98.375 ms, including task projection samples; no discovery/parseTaskRecord frames are sampled in the daemon-present CLI client. ESM compile self **across all modules** remains 44.375 vs 40.334 ms. The daemon does its reconciliation/projection in another process, which these client profiles do not sample. Thus the profiles identify removed fresh client discovery while the wall-clock matched run measures total user-visible cost; profile samples are not summed or treated as speedup estimates. [Profiles](profiles/), [aggregation](profiles/analyze.py), [summary](profiles/summary.json).

## Reproduction and artifacts

### Artifact formatting repair

The native formatter identified 183 of the 546 newly added JSON artifacts.
Formatting changed only those representations: every ordered JSON structure,
string, and exact Decimal numeric value is unchanged across all 546 artifacts;
the other 363 JSON files remain byte-identical. Sample metrics, full captured
output, source/build fingerprints, and CPU profiles are preserved. The latest
ledger row changed padding only; every historical ledger row is unchanged.

The reproduction runner now writes JSON through native formatter stdin, outside
the timed invocation. Original samples were measured by the earlier runner:
`metadata.runnerSha256` retains that original fingerprint. Its byte-for-byte
[archive](measured-runner.mjs.txt) and the distinct final reproduction-runner hash
are recorded in [formatting provenance](formatting-provenance.json), together
with original/final artifact byte hashes and the reproducible direct ordered
JSON/Decimal comparison against original commit `b897c3e`. The comparison preserves
object keys and array positions, compares strings/types exactly, and parses every
number as `decimal.Decimal` without float conversion or normalization. All 546
artifact pairs pass; no semantic digest or canonical encoding is asserted.
No benchmark was rerun and query source/test behavior is unchanged by this repair.

Native formatting checks pass across all new JSON. The check across changed
files has only `performance.md` remaining, due to historical table formatting;
the added row matches native formatter padding. Whole-repository checks on the
fresh parent and candidate report exactly the same 273 inherited failure paths,
with no new failures. [Comparison](formatting-checks.json) and [logs](verification/).

Build fresh parent `889d0f2` and candidate from source with `nub install`, `nub run prepack`, `nub run build`. Run `node benchmarks/cli/workflow-specd-cli-query-2026-09-30.mjs`; environment overrides `SPEC_QUERY_PARENT`, `SPEC_QUERY_FIXTURE`, `SPEC_QUERY_WORK` select the fresh parent, unchanged fixture and a new empty measurement directory. The runner adapts the repository CLI-daemon-check process/readiness/parity instrumentation and existing CLI list/show/next routes. Run `python3 benchmarks/cli/daemon-query-2026-09-30/self-check.py` to recompute full evidence parity, counts, order, source hashes and summaries without sampling.

[Predeclared plan](plan.md) · [raw JSON aggregate](results.json) · [CSV](samples.csv) · [raw records](raw/) · [runner](../workflow-specd-cli-query-2026-09-30.mjs) · [self-check](self-check.py).
