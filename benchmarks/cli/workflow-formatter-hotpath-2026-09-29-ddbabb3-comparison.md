# Workflow formatter hot-path comparison: `ddbabb3`

## Scope and reproducibility

- Fixture: `/tmp/workflow-cli-bench.R2NpxP`, 69 files, SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`; verified before and after each run and unchanged.
- Runtime: Node v24.21.0, Darwin 24.6.0, arm64 Apple M4 Pro, 12 logical CPUs.
- Base: `8d08284bed243b0f0cffa0066c0f483951017601`. Comparison applies only `ddbabb376b5f6521554bfa8fe8d78245c9294263` as a staged patch; staged diff SHA-256 `de2a1332aca5da7b96ac7cad577452e50bfaddcf1f991e67c7990509dd445af5`; no unstaged source diff.
- Each timing set has 2 warmups and 20 measured fresh-process samples per route, sequential round-robin with no concurrent route samples. Each sample measures process spawn through exit. JSON records all individual samples, output hashes, exit codes, route arguments, fixture digest, runtime, and capture time.
- Captured at `10:13:41.469Z` (base timings), `10:15:18.308Z` (base profiles), `10:21:16.668Z` (after timings), and `10:21:31.875Z` (after profiles), 2026-09-29. The full 111-route benchmark ran `10:16:03.519Z–10:19:01.155Z`; the benchmark coordinator confirmed both timing sets completed outside that window.
- The timing runner records each duration and the overall capture completion time, but not a wall-clock timestamp per sample. The recorded sequence uses 2 warmups and 20 sequential samples per route, with no concurrent samples inside a set. The CPU-profile sets were also captured outside the 111-route window. The paired wall-time results below are concurrency-controlled against that run.

## Timings

| Route | Exit | Base median / p95 (ms) | After median / p95 (ms) | Median delta |
|---|---:|---:|---:|---:|
| `repair format --check` (all) | 1 | 280.000 / 289.261 | 280.881 / 283.626 | +0.881 ms (+0.31%) |
| `repair format specs/BenchSpec000A.spec --check` | 1 | 254.150 / 262.299 | 255.260 / 257.833 | +1.110 ms (+0.44%) |
| `check` | 0 | 284.680 / 289.337 | 266.117 / 269.785 | -18.563 ms (-6.52%) |
| `query list task` | 0 | 298.627 / 306.973 | 280.604 / 286.724 | -18.023 ms (-6.04%) |

Every route had 20 measured samples, 2 warmups, and one stable output variant. Base and after stdout byte counts, stdout SHA-256, stderr SHA-256, and exit codes match exactly for all four routes. Full format reports 26 artifacts needing formatting; targeted format reports the selected Spec needing formatting. Both are check-only runs and do not write the fixture.

## Profile evidence

The profile harness stores three API-level CPU profiles (full format, targeted format, repository check) and four fresh-process CPU profiles (the same routes plus `query list task`) for each code state. API profiles omit module imports; full-process profiles include CLI startup. Sampling interval is 250 microseconds. Profiled wall durations are affected by Inspector overhead and must not be compared with the fresh-process timing medians.

Measured base API-profile samples:

- Full format: `formatPlan` inclusive 109.58 ms; `analyzePhaseTasksArtifact` 66.12 ms; `internalPhaseTasks` 47.16 ms. Top sampled application self time was `wrapBlockTextLine` 12.42 ms, then `parseTaskRecord` 5.25 ms.
- Targeted format: `formatPlan` 48.38 ms; `validateWorkflowCandidate` 43.67 ms; `internalPhaseTasks` 39.25 ms. Top application self time was `parseTaskRecord` 5.50 ms and `sourceValueSpan` 1.83 ms.
- Repository check: `discoverRepository` 72.92 ms; `analyzeWorkflowArtifactForDiscovery` 69.05 ms; `decodeArtifact` 68.42 ms; `analyzePhaseTasksArtifact` 58.29 ms; `internalPhaseTasks` 40.25 ms. Top application self time was `wrapBlockTextLine` 9.92 ms, then `parseTaskRecord` 6.12 ms.
- Query fresh-process profile: inclusive `discoverRepository` 115.87 ms, `analyzeWorkflowArtifactForDiscovery` 110.50 ms, `decodeArtifact` 110.21 ms, `analyzePhaseTasksArtifact` 67.67 ms, and `internalPhaseTasks` 48.25 ms. Top sampled application self time was `wrapBlockTextLine` 12.96 ms, `parseTaskRecord` 7.33 ms, and `copyCodecModel` 5.37 ms. Node module compilation contributed about 43.92 ms of self time.

Measured after-patch API-profile samples:

- Full format remains dominated inclusively by `formatPlan` 109.71 ms and `analyzePhaseTasksArtifact` 52.58 ms; top application self time is `wrapBlockTextLine` 12.71 ms and `parseTaskRecord` 6.17 ms.
- Targeted format remains dominated inclusively by `formatCandidate`/`formatPlan` 50.25 ms, `validateWorkflowCandidate` 45.71 ms, and `parsePhaseTasks` 41.21 ms. Top application self time is `parseTaskRecord` 7.17 ms.
- Repository check inclusive work falls to `discoverRepository` 54.71 ms, `decodeArtifact` and `analyzeWorkflowArtifactForDiscovery` 50.87 ms, `analyzePhaseTasksArtifact` 42.08 ms, and `internalPhaseTasks` 39.41 ms. `wrapBlockTextLine` is absent from sampled application self frames; `parseTaskRecord` is 5.87 ms.
- Query fresh-process profile inclusive work falls to `discoverRepository` 93.58 ms, `decodeArtifact` and `analyzeWorkflowArtifactForDiscovery` 88.08 ms, `analyzePhaseTasksArtifact` 53.13 ms, and `internalPhaseTasks` 49.38 ms. `wrapBlockTextLine` is absent from sampled application self frames; `parseTaskRecord` is 6.88 ms and `copyCodecModel` 4.88 ms.

## Findings and next TDD slice

**Measured:** the applied patch moves formatter self-time out of the top sampled frames for repository check and query and lowers inclusive discovery/analysis samples there. Full and targeted formatting still sample the same broad analysis work. The timing medians show controls within +0.5% and check/query reductions near 6%, but those deltas are provisional pending a host-quiet rerun.

**Hypothesis for next slice:** targeted formatting spends most of its API-profile time validating unselected Phase Task candidates (`validateWorkflowCandidate` → `parsePhaseTasks` → `internalPhaseTasks`) although it renders only the selected Spec. A diagnostic-only path for unselected candidates may avoid formatter-only role/span/group metadata while preserving all existing validation diagnostics. This is a hypothesis from profile attribution; it needs a focused benchmark and diagnostic-parity test before implementation.

Suggested TDD boundary: add a test where the selected Spec is formatted while an unrelated Phase Task artifact is malformed, and assert byte-for-byte diagnostic parity with the current route. Then prototype skipping formatter-only projection for unselected candidates and compare targeted route timing plus the full formatter and repository-check controls. Keep selection-failure and missing-path behavior unchanged; validate the docs contract that unrelated invalid candidates can block targeted formatting (`docs/workflow-cli.md`).

## Artifact map and checks

- `workflow-formatter-hotpath-2026-09-29-profile.mjs`: reproducible timing/profile runner.
- `workflow-formatter-hotpath-2026-09-29-measurements.json` and `workflow-formatter-hotpath-2026-09-29-after-ddbabb3-measurements.json`: per-sample timings and parity.
- `workflow-formatter-hotpath-2026-09-29-profiles.json` and `workflow-formatter-hotpath-2026-09-29-after-ddbabb3-profiles.json`: profile summaries and attribution.
- Matching `*.cpuprofile` files: raw V8 profiles for API and full-process routes.
- `workflow-formatter-hotpath-2026-09-29-findings.md`: baseline findings and the initial next-slice recommendation.

`nub run build` passed on the base and after-patch states. The fixture checks returned the expected statuses above. `node --check` on the runner, `git diff --check`, and `git diff --cached --check` passed. No test suite was run. No `performance.md` file was changed.
