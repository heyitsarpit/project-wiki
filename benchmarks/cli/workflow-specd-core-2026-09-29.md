# Persistent workspace core benchmark

- Run started (IST): 2026-09-29 21:29:35
- Source commit: `bb0ecb6bef1e1dc056eb86aac578cceed0ea9767`
- Candidate source SHA-256: `a2eddff4550a2a00e803a5d438a1f0b26407d4bc9f17f34f82baf303f14e3a2f`
- Candidate source files: src/checked-repository.ts, src/repository-discovery.ts, src/repository-graph.ts, src/workflow-workspace-validation.ts, src/workflow-workspace.ts, src/test/workflow-workspace.test.ts, benchmarks/cli/workflow-specd-core-2026-09-29.mjs
- Fixture: 69-file CLI benchmark archive, SHA-256 `04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef`
- Runtime: Node v24.21.0, darwin arm64; Apple M4 Pro
- Sampling: 2 warmups + 20 measured paired samples; candidate-first and baseline-first order alternate; arithmetic median and nearest-rank p95; raw speedup is median baseline ÷ median candidate.
- Parity: every pair compared exact repository check result structures; all 80 pairs passed.

| Workload         | Full one-shot median | Persistent workspace median | Raw speedup | Samples |
| ---------------- | -------------------: | --------------------------: | ----------: | ------: |
| Initial index    |            62.824 ms |                   67.957 ms |      0.924× |      20 |
| One-file update  |            61.653 ms |                    4.707 ms |     13.099× |      20 |
| 100-file update  |            70.062 ms |                   18.546 ms |      3.778× |      20 |
| Restart/re-index |            61.011 ms |                   65.445 ms |      0.932× |      20 |

## Additional measurements

- Initial full snapshot materialization median: 2.010 ms; open plus full snapshot median: 69.974 ms.
- One-file update p95: 73.318 ms full check vs 4.885 ms workspace update.
- One-file full snapshot materialization median: 2.281 ms.
- Snapshot method: one lazy full immutable snapshot access timed separately per sample; the reported p50 is the arithmetic median of 20 materialization timings.
- 100-file update p95: 75.996 ms full check vs 20.153 ms workspace update.
- 100-file full snapshot materialization median: 2.342 ms.
- Restart full snapshot materialization median: 1.959 ms; reopen plus full snapshot median: 67.365 ms.
- Post-index process RSS p50: 196935680 bytes one-shot vs 213647360 bytes workspace; retained RSS delta p50: 80396288 vs 97157120 bytes.
- Post-index heap p50: 32499856 bytes one-shot vs 35904440 bytes workspace; retained heap delta p50: 8152608 vs 11557816 bytes.

## Limits

- The baseline is the current full one-shot checker on the same fixture and runtime, not a matched pre-optimization 28c6ebe daemon route; these measurements do not establish cumulative 10× speedup.
- Workspace update timing excludes lazy full snapshot materialization; that cost is measured separately. A consumer that requests a full flattened snapshot after every event pays that additional cost.
- Sorted public `RepositoryDiscovery` and immutable source-snapshot containers are still materialized on update; parsing and semantic validation are limited to changed files and affected dependents.
- Restart measurement is same-process close/reopen and re-index, not process startup or socket reconnect.
- Memory values are retained deltas over a fresh Node child baseline after forced GC, not total machine or daemon memory under editor load.

## Verification

- `nub run build`: passed.
- `node --test dist/test/workflow-workspace.test.js`: 5/5 passed, including create/change/delete, watcher updates, exact full-check oracle parity, and affected-path counters.
- `nub run lint`: no warnings in changed files; remaining warnings are in pre-existing CLI, benchmark, and VS Code files.
- `nub run check`: still fails on 38 pre-existing formatter findings in unchanged benchmark records and `performance.md`; after formatting this report, no file in this slice is listed. No unrelated formatting was applied.
- `nub run test`: interrupted at 8 minutes while CPU-bound in `workflow-artifacts.test.js`; the suite did not reach a final total. Two failures emitted earlier were reproduced on the unchanged baseline commit `3db36635ac93c226af76ce7c281ef7f22735ccf8` using its existing `dist/`: `preflight rejects an existing local reference with the wrong source scope` (expected false, got true) and `Spec serialized keys reject uppercase and hyphenated aliases` (accepted `blocked-by`).
