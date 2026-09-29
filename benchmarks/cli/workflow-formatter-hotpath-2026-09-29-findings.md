# Workflow CLI formatter hot path — 2026-09-29

## Scope

- Checkout: `8d08284bed243b0f0cffa0066c0f483951017601` (`8d08284`).
- Runtime: Node `v24.21.0`, macOS arm64, Apple M4 Pro.
- CLI entry: `dist/workflow-cli.js`, built with `nub run build`.
- Fixture: `/tmp/workflow-cli-bench.R2NpxP`, 69 files, 25,746 lines, SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`.
- The timing harness verified the fixture hash before and after its samples. Output and exit status were stable across all 20 samples for each route.

## Commands and wall time

Each route had two warmups and 20 measured invocations. Samples ran sequentially in round-robin order. Every invocation launched a fresh Node process; timings include process startup and exit. P95 uses nearest rank.

| Route | Median | P95 | Range | Result |
|---|---:|---:|---:|---|
| `repair format --check` | 275.965 ms | 282.051 ms | 272.767–286.302 ms | Exit 1; 26 artifacts need formatting; `written: false` |
| `repair format specs/BenchSpec000A.spec --check` | 252.552 ms | 264.850 ms | 248.234–265.713 ms | Exit 1; the selected Spec needs formatting; `written: false` |
| `check` | 281.606 ms | 288.494 ms | 278.157–291.404 ms | Exit 0; no diagnostics |
| `query list task` | 298.627 ms | 306.973 ms | 292.563–309.444 ms | Exit 0; stable 849,325-byte JSON output |

The formatter exit codes are the expected check result for this generated fixture, which is not fully canonical. The commands did not write to it.

Reproduce from the repository root:

```sh
nub install
nub run build
node benchmarks/cli/workflow-formatter-hotpath-2026-09-29-profile.mjs timings
node benchmarks/cli/workflow-formatter-hotpath-2026-09-29-profile.mjs profiles
```

## Profile evidence

Two profile scopes are saved. API profiles use V8 Inspector sampling at 250 μs after importing the CLI, so they isolate `runWorkflowCli`. Full-process profiles use Node `--cpu-prof` and include startup, ESM loading, and command execution. CPU sample totals are estimates; inclusive rows overlap and are not additive. Full-process profiling adds overhead, so use the timing table for wall-time comparisons.

| Route | API-profile top product self time | Largest product-code inclusive paths |
|---|---|---|
| Full formatter check | `wrapBlockTextLine` 12.422 ms; `parseTaskRecord` 5.250 ms | `formatPlan` 109.582 ms; `analyzePhaseTasksArtifact` 66.123 ms; `internalPhaseTasks` 47.161 ms; `analyzeSpecArtifact` 31.000 ms |
| Targeted Spec check | `parseTaskRecord` 5.500 ms; `sourceValueSpan` 1.834 ms | `formatPlan` 48.377 ms; `validateWorkflowCandidate` 43.668 ms; `parsePhaseTasks` / `internalPhaseTasks` 39.252 ms; `parseLayout` 25.997 ms |
| Repository check | `wrapBlockTextLine` 9.918 ms; `parseTaskRecord` 6.120 ms; `freezeTree` 3.875 ms | `discoverRepository` 72.920 ms; `analyzeWorkflowArtifactForDiscovery` 69.045 ms; `decodeArtifact` 68.420 ms; `analyzePhaseTasksArtifact` 58.293 ms |
| Task query, full process | `compileSourceTextModule` 43.915 ms; `parseTaskRecord` 7.332 ms; `copyCodecModel` 5.374 ms | `discoverRepository` 115.873 ms; `decodeArtifact` 110.207 ms; `analyzePhaseTasksArtifact` 67.667 ms; `internalPhaseTasks` 48.248 ms |

The targeted formatter profile shows the selected artifact is cheap relative to repository-wide candidate validation: only 4.5 ms inclusive was sampled under `validateSpecArtifact`, while `validateWorkflowCandidate` and `parsePhaseTasks` dominate the call. `formatPlan` maps the snapshot files and validates unselected workflow candidates before selecting the requested output. The documented behavior allows unrelated invalid candidates to block a targeted format operation, so skipping those validations would change its contract.

Across fresh-process profiles, Node's `compileSourceTextModule` accumulated 42.506–46.917 ms of sampled self time and ranked above individual application functions. The formatter leaders remained `wrapBlockTextLine` (about 11–13 ms in full formatting and repository checks) and `parseTaskRecord` (about 5–7 ms). Task listing also spends most sampled inclusive time in repository discovery and artifact decoding before producing its JSON result. These are profile observations; the relative wall-time share of module loading was not separately isolated.

Profile paths map generated `dist/*.js` modules back to their corresponding `src/*.ts` modules. `generatedLine` and `generatedColumn` refer to the emitted JavaScript profile, not source line numbers.

## Next TDD optimization slice

Add a diagnostic-only path for *unselected* Phase Task candidates used by `validateWorkflowCandidate` in `repair format <path> --check`. Today that branch calls `parsePhaseTasks`; `internalPhaseTasks` constructs formatter role/span/group metadata even though the caller consumes only diagnostics. Preserve the rule that invalid unselected candidates still block targeted formatting.

Start with a regression that targets `specs/BenchSpec000A.spec` while an unrelated Phase Task contains a known syntax or semantic error. Assert the exact diagnostic remains unchanged. Then add parity cases for valid Phase Task input and compare the existing parser and diagnostic-only path. Re-run the 69-file targeted route; its profile attributes about 39.3 ms inclusive to Phase Task parsing in a roughly 62.4 ms profiled API call. That gives this slice a measured opportunity to reduce targeted-check wall time without weakening repository validation. The benefit is a hypothesis until the implementation is measured.

## Artifacts

- `workflow-formatter-hotpath-2026-09-29-profile.mjs` — sequential timing and profiling harness.
- `workflow-formatter-hotpath-2026-09-29-measurements.json` — raw timing samples, output hashes, environment, and fixture identity.
- `workflow-formatter-hotpath-2026-09-29-profiles.json` — API and full-process profile summaries.
- Seven `.cpuprofile` files — raw formatter, repository-check, and task-query profiles for Chrome DevTools or another V8 profile viewer.
