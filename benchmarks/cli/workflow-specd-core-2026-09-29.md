# Persistent workspace core benchmark

- Run started (IST): 2026-09-29 22:17:18
- Source commit: `46f08a714c4964dbdd1854da0c2a518b61c7f287`
- Candidate source SHA-256: `e64b9608568f79ed0a6dfc6101b7a5c41295dbe50a3ef771528b9045ae5c72d2`
- Candidate source files: src/checked-repository.ts, src/repository-discovery.ts, src/repository-graph.ts, src/workspace-delta-map.ts, src/workflow-workspace-validation.ts, src/workflow-workspace.ts, src/test/workflow-workspace.test.ts, benchmarks/cli/workflow-specd-core-2026-09-29.mjs
- Fixture: 69-file CLI benchmark archive, SHA-256 `04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef`
- Runtime: Node v24.21.0, darwin arm64; Apple M4 Pro
- Sampling: 2 warmups + 20 measured paired samples; candidate-first and baseline-first order alternate; arithmetic median and nearest-rank p95; raw speedup is median baseline ÷ median candidate.
- Parity: all 100 recorded one-call/final-sequence comparisons matched exact repository check results. The repeated route also records 65 paired latency timings per sample; its full-result parity comparison is at the end of each 65-update sequence.

## Paired results

- **Initial index:** 62.418 ms → 68.756 ms; 0.908× speedup (20 paired samples).
- **One-file update:** 61.793 ms → 4.227 ms; 14.617× speedup (20 paired samples).
- **100-file update:** 71.424 ms → 19.458 ms; 3.671× speedup (20 paired samples).
- **Restart/re-index:** 61.544 ms → 67.083 ms; 0.917× speedup (20 paired samples).
- **65 repeated one-file updates:** 4498.382 ms → 336.229 ms; 13.379× speedup (20 paired samples).

## Additional measurements

- Initial full snapshot materialization median: 5.073 ms; open plus full snapshot median: 73.791 ms.
- One-file update p95: 64.183 ms full check vs 10.630 ms workspace update.
- One-file full snapshot materialization median: 5.145 ms.
- Snapshot method: one lazy full immutable snapshot access timed separately per sample; the reported p50 is the arithmetic median of 20 materialization timings.
- 100-file update p95: 75.510 ms full check vs 26.437 ms workspace update.
- 100-file full snapshot materialization median: 5.253 ms.
- Restart full snapshot materialization median: 5.105 ms; reopen plus full snapshot median: 72.155 ms.
- The repeated-update row compares totals for 65 successive full checks against 65 successive workspace updates. Across 1300 measured per-update timings, p50/p95 was 67.500 ms / 87.268 ms for full checks and 4.593 ms / 5.249 ms for workspace updates. The 20 measured sequences performed 44 top-level map/set delta compactions and materialized 17518 entries at p50.
- Post-index process RSS p50: 194281472 bytes one-shot vs 209944576 bytes workspace; retained RSS delta p50: 76808192 vs 94371840 bytes.
- Post-index heap p50: 32569432 bytes one-shot vs 35979808 bytes workspace; retained heap delta p50: 8152640 vs 11563312 bytes.

## Limits

- The baseline is the current full one-shot checker on the same fixture and runtime, not a matched pre-optimization 28c6ebe daemon route; these measurements do not establish cumulative 10× speedup.
- Workspace update timing excludes lazy full snapshot materialization; that cost is measured separately. A consumer that requests a full flattened snapshot after every event pays that additional cost.
- Workspace and validation indexes use copy-on-write map/set deltas, avoiding whole-index clones on each update. They materialize after 32 update generations; the 65-update route crosses two compaction boundaries and reports p50/p95 per update plus compaction counts. Sorted public `RepositoryDiscovery` arrays are still merged/materialized on update; parsing and semantic validation are limited to changed files and affected dependents.
- Restart measurement is same-process close/reopen and re-index, not process startup or socket reconnect.
- Memory values are retained deltas over a fresh Node child baseline after forced GC, not total machine or daemon memory under editor load.

## Reproduction

At the measured source commit above, run `nub run build` followed by `node benchmarks/cli/workflow-specd-core-2026-09-29.mjs` from the repository root. The runner prints one JSON summary to stdout and rewrites `benchmarks/cli/workflow-specd-core-2026-09-29.json`, `.csv`, and `.md`; its source fingerprint is computed from the files listed above. The recorded source commit and fingerprint identify the implementation used for this capture.

## Verification

- At this measured source commit, `nub run build` and `node --test dist/test/workflow-workspace.test.js` passed; the workspace suite covers 17 cases, including final full-check parity after the 65-update compaction workload.
- `node --check benchmarks/cli/workflow-specd-core-2026-09-29.mjs`, focused formatting checks, and `git diff --check` passed. `nub run lint` exited 0 with no warnings in changed code; remaining warnings were in unchanged CLI, benchmark, and VS Code files.
- The full `nub run test` suite was not rerun after repair. A previous broad attempt was stopped after eight minutes while CPU-bound in `workflow-artifacts.test.js`, without a final total. Its two earlier failures were separately reproduced read-only on baseline `3db36635ac93c226af76ce7c281ef7f22735ccf8`: `node --test --test-name-pattern='preflight rejects an existing local reference with the wrong source scope' dist/test/spec-reference-migration.test.js` (expected `false`, got `true`) and `node --test --test-name-pattern='Spec serialized keys reject uppercase and hyphenated aliases' dist/test/validator.test.js` (`blocked-by` was accepted).
