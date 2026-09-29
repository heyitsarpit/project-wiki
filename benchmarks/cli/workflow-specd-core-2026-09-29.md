# Persistent workspace core benchmark

- Run started (IST): 2026-09-29 23:09:17
- Source commit: `4d6430d6197dfcbd31b83860b4f33a9a5ce04e54`
- Candidate source SHA-256: `e755741d64fd8b1c6ace23809278c12e427c0fd9152907169d705a03a76c8e9b`
- Candidate source files: src/checked-repository.ts, src/repository-discovery.ts, src/repository-graph.ts, src/workspace-delta-map.ts, src/workflow-workspace-validation.ts, src/workflow-workspace.ts, src/test/workflow-workspace.test.ts, src/test/workspace-delta-map.test.ts, benchmarks/cli/workflow-specd-core-2026-09-29.mjs
- Fixture: 69-file CLI benchmark archive, SHA-256 `04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef`
- Runtime: Node v24.21.0, darwin arm64; Apple M4 Pro
- Sampling: 2 warmups + 20 measured paired samples; candidate-first and baseline-first order alternate; arithmetic median and nearest-rank p95; raw speedup is median baseline ÷ median candidate.
- Parity: all 100 recorded one-call/final-sequence comparisons matched exact repository check results. The repeated route also records 65 paired latency timings per sample; its full-result parity comparison is at the end of each 65-update sequence.

## Paired results

- **Initial index:** 59.995 ms → 65.719 ms; 0.913× speedup (20 paired samples).
- **One-file update:** 58.237 ms → 3.940 ms; 14.781× speedup (20 paired samples).
- **100-file update:** 67.457 ms → 18.666 ms; 3.614× speedup (20 paired samples).
- **Restart/re-index:** 58.639 ms → 62.889 ms; 0.932× speedup (20 paired samples).
- **65 repeated one-file updates:** 3908.465 ms → 310.826 ms; 12.574× speedup (20 paired samples).

## Additional measurements

- Initial full snapshot materialization median: 4.954 ms; open plus full snapshot median: 70.354 ms.
- One-file update p95: 65.602 ms full check vs 12.145 ms workspace update.
- One-file full snapshot materialization median: 4.877 ms.
- Snapshot method: one lazy full immutable snapshot access timed separately per sample; the reported p50 is the arithmetic median of 20 materialization timings.
- 100-file update p95: 70.890 ms full check vs 35.694 ms workspace update.
- 100-file full snapshot materialization median: 4.896 ms.
- Restart full snapshot materialization median: 4.932 ms; reopen plus full snapshot median: 68.436 ms.
- The repeated-update row compares totals for 65 successive full checks against 65 successive workspace updates. Across 1300 measured per-update timings, p50/p95 was 58.516 ms / 71.702 ms for full checks and 3.935 ms / 4.555 ms for workspace updates. The 20 measured sequences performed 44 top-level map/set delta compactions and materialized 17518 entries at p50.
- Post-index process RSS p50: 193282048 bytes one-shot vs 208420864 bytes workspace; retained RSS delta p50: 77692928 vs 93863936 bytes.
- Post-index heap p50: 32571216 bytes one-shot vs 35981728 bytes workspace; retained heap delta p50: 8152560 vs 11563376 bytes.

## Limits

- The baseline is the current full one-shot checker on the same fixture and runtime, not a matched pre-optimization 28c6ebe daemon route; these measurements do not establish cumulative 10× speedup.
- Workspace update timing excludes lazy full snapshot materialization; that cost is measured separately. A consumer that requests a full flattened snapshot after every event pays that additional cost.
- Workspace and validation indexes use copy-on-write map/set deltas, avoiding whole-index clones on each update. They materialize after 32 update generations; the 65-update route crosses two compaction boundaries and reports p50/p95 per update plus compaction counts. Sorted public `RepositoryDiscovery` arrays are still merged/materialized on update; parsing and semantic validation are limited to changed files and affected dependents.
- Each changed candidate is overlaid into the source snapshot by copying all captured `contents` entries and mapping all captured `files`; deletes similarly copy the map and filter the file list. This is O(N) source-snapshot work per changed path and is included in the measured update latencies; the 100-file route pays it for each changed path.
- Restart measurement is same-process close/reopen and re-index, not process startup or socket reconnect.
- Memory values are retained deltas over a fresh Node child baseline after forced GC, not total machine or daemon memory under editor load.

## Reproduction

At the measured source commit above, run `nub run build` followed by `node benchmarks/cli/workflow-specd-core-2026-09-29.mjs` from the repository root. The runner prints one JSON summary to stdout and rewrites `benchmarks/cli/workflow-specd-core-2026-09-29.json`, `.csv`, and `.md`; its source fingerprint is computed from the files listed above. The recorded source commit and fingerprint identify the implementation used for this capture.

## Verification

- At this measured source commit, `nub run build` and `node --test dist/test/workflow-workspace.test.js dist/test/workspace-delta-map.test.js` passed all 22 tests, including empty Plan/Epic/Spec identity parity, empty Epic ownership, delete/reinsert iteration order, and final full-check parity after the 65-update compaction workload.
- `node --check benchmarks/cli/workflow-specd-core-2026-09-29.mjs`, focused formatting checks, and `git diff --check` passed. `nub run lint` exited 0 with no warnings in changed code; remaining warnings were in unchanged CLI, benchmark, and VS Code files.
- The full `nub run test` suite was not rerun after repair. A previous broad attempt was stopped after eight minutes while CPU-bound in `workflow-artifacts.test.js`, without a final total. Its two earlier failures were separately reproduced read-only on baseline `3db36635ac93c226af76ce7c281ef7f22735ccf8`: `node --test --test-name-pattern='preflight rejects an existing local reference with the wrong source scope' dist/test/spec-reference-migration.test.js` (expected `false`, got `true`) and `node --test --test-name-pattern='Spec serialized keys reject uppercase and hyphenated aliases' dist/test/validator.test.js` (`blocked-by` was accepted).
