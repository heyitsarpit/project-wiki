# Persistent workspace core benchmark

- Run started (IST): 2026-09-29 22:54:38
- Source commit: `5e1c6ac5d52b2f43149437964520ca271033a7e5`
- Candidate source SHA-256: `d74adc715823be4e6b74b434e012061e4e76a29b099ddcb4cc87604bb19d21de`
- Candidate source files: src/checked-repository.ts, src/repository-discovery.ts, src/repository-graph.ts, src/workspace-delta-map.ts, src/workflow-workspace-validation.ts, src/workflow-workspace.ts, src/test/workflow-workspace.test.ts, src/test/workspace-delta-map.test.ts, benchmarks/cli/workflow-specd-core-2026-09-29.mjs
- Fixture: 69-file CLI benchmark archive, SHA-256 `04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef`
- Runtime: Node v24.21.0, darwin arm64; Apple M4 Pro
- Sampling: 2 warmups + 20 measured paired samples; candidate-first and baseline-first order alternate; arithmetic median and nearest-rank p95; raw speedup is median baseline ÷ median candidate.
- Parity: all 100 recorded one-call/final-sequence comparisons matched exact repository check results. The repeated route also records 65 paired latency timings per sample; its full-result parity comparison is at the end of each 65-update sequence.

## Paired results

- **Initial index:** 59.121 ms → 65.407 ms; 0.904× speedup (20 paired samples).
- **One-file update:** 58.793 ms → 4.047 ms; 14.528× speedup (20 paired samples).
- **100-file update:** 68.853 ms → 18.893 ms; 3.644× speedup (20 paired samples).
- **Restart/re-index:** 59.056 ms → 63.402 ms; 0.931× speedup (20 paired samples).
- **65 repeated one-file updates:** 3993.115 ms → 286.517 ms; 13.937× speedup (20 paired samples).

## Additional measurements

- Initial full snapshot materialization median: 4.691 ms; open plus full snapshot median: 69.857 ms.
- One-file update p95: 61.641 ms full check vs 4.665 ms workspace update.
- One-file full snapshot materialization median: 4.880 ms.
- Snapshot method: one lazy full immutable snapshot access timed separately per sample; the reported p50 is the arithmetic median of 20 materialization timings.
- 100-file update p95: 72.885 ms full check vs 32.781 ms workspace update.
- 100-file full snapshot materialization median: 4.945 ms.
- Restart full snapshot materialization median: 4.791 ms; reopen plus full snapshot median: 68.327 ms.
- The repeated-update row compares totals for 65 successive full checks against 65 successive workspace updates. Across 1300 measured per-update timings, p50/p95 was 59.422 ms / 77.984 ms for full checks and 3.986 ms / 4.473 ms for workspace updates. The 20 measured sequences performed 44 top-level map/set delta compactions and materialized 17518 entries at p50.
- Post-index process RSS p50: 193380352 bytes one-shot vs 208306176 bytes workspace; retained RSS delta p50: 79134720 vs 91881472 bytes.
- Post-index heap p50: 32571056 bytes one-shot vs 35980072 bytes workspace; retained heap delta p50: 8152232 vs 11561672 bytes.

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

- At this measured source commit, `nub run build` and `node --test dist/test/workflow-workspace.test.js dist/test/workspace-delta-map.test.js` passed all 20 tests, including empty-spec identity parity, delete/reinsert iteration order, and final full-check parity after the 65-update compaction workload.
- `node --check benchmarks/cli/workflow-specd-core-2026-09-29.mjs`, focused formatting checks, and `git diff --check` passed. `nub run lint` exited 0 with no warnings in changed code; remaining warnings were in unchanged CLI, benchmark, and VS Code files.
- The full `nub run test` suite was not rerun after repair. A previous broad attempt was stopped after eight minutes while CPU-bound in `workflow-artifacts.test.js`, without a final total. Its two earlier failures were separately reproduced read-only on baseline `3db36635ac93c226af76ce7c281ef7f22735ccf8`: `node --test --test-name-pattern='preflight rejects an existing local reference with the wrong source scope' dist/test/spec-reference-migration.test.js` (expected `false`, got `true`) and `node --test --test-name-pattern='Spec serialized keys reject uppercase and hyphenated aliases' dist/test/validator.test.js` (`blocked-by` was accepted).
