# Cumulative workflow CLI benchmark

Timed run: 2026-09-30T03:34:09.512Z–2026-09-30T03:42:41.368Z UTC (2026-09-30, 09:04:09–2026-09-30, 09:12:41 IST). Final artifact assembly: 2026-09-30T03:52:15.539Z UTC / 2026-09-30, 09:22:15 IST.

Baseline: `28c6ebe931e8de9af7f4083161183dcee3cb3690` (CLI SHA-256 `9f55948e0636faa2d6b42297a52bbaa2fd77de90f05841acd6928b3c7a5bf268`). Integrated HEAD: `cb82f73dec4c60f9efd0fd6040b8b7791cb7936f` (CLI SHA-256 `b4777e02e73010e780be1ed0c02639b45a81fac65cef13edadb92bf8f63e7a91`). Source tree hashes are recorded in the JSON.

Fixture: 69 files, 25746 lines, 1025 tasks; SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`. The regenerated fixture matched the preserved 69-file fixture hash.

## Per-route results

| Route | Baseline p50 (ms) | Integrated p50 (ms) | Baseline p95 (ms) | Integrated p95 (ms) | Median paired ratio | Signature parity |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `check-root-flag` | 1068.092 | 266.052 | 1107.465 | 278.150 | 4.015× | 20/20 pairs |
| `cli-help` | 156.940 | 21.182 | 161.818 | 22.838 | 7.403× | 20/20 pairs |
| `cli-version` | 157.222 | 21.264 | 163.469 | 22.999 | 7.331× | 20/20 pairs |
| `query-list-task` | 1088.776 | 278.848 | 1140.074 | 290.210 | 3.875× | 20/20 pairs |
| `query-show-task` | 1067.282 | 264.568 | 1105.536 | 273.864 | 4.035× | 20/20 pairs |
| `query-next` | 1082.348 | 269.343 | 1124.053 | 281.807 | 3.991× | 20/20 pairs |
| `repair-format-check` | 1065.835 | 267.918 | 1088.961 | 282.306 | 3.942× | 20/20 pairs |
| `repair-format-check-targeted` | 1063.465 | 243.819 | 1096.593 | 256.784 | 4.365× | 20/20 pairs |
| `repair-format-write` | 3075.274 | 634.847 | 3152.764 | 657.297 | 4.825× | 20/20 pairs |
| `repair-format-write-targeted` | 2843.790 | 299.595 | 2879.964 | 306.659 | 9.414× | 20/20 pairs |
| `repair-migrate-spec-refs-dry-run` | 1963.648 | 285.849 | 2008.164 | 292.880 | 6.836× | 20/20 pairs |

Exact normalized stdout/stderr signatures matched in 220/220 measured pairs across 11 routes. No included sample was unavailable, failed, or timed out. The two formatter check routes consistently return exit code 1 because the pinned fixture is intentionally unformatted.

Ratios are baseline latency divided by integrated latency for each route. No aggregate score is computed, and this cumulative before/after comparison does not attribute gains to any one optimization or imply adoption.

## Method and limits

- 20 alternating paired samples per route after two warmups per variant. Odd pairs run baseline first; even pairs run integrated first. CLI samples ran serially, then the planned VS Code phase follows separately.
- The shared 11-route set covers CLI help/version, check, query list/show/next, refs dry-run, and formatter full/targeted check/write. Other CLI routes and protocol variants were not measured in this scoped matrix. At the baseline revision, the declared package-bin path is absent; both commits were invoked through their emitted `.mjs` entry files directly. The current entry also loads a hashed child bundle; all emitted CLI file hashes are recorded in the JSON.
- Each CLI call ran against a fresh recursive copy of the fixture; copy/setup time is recorded separately from command latency. Formatter writes affected only their disposable sample copies.
- The normalized signature replaces only the exact per-sample workdir with `<SCRATCH>` and the fixed fixture root prefix with `<FIXTURE>`. Raw output hashes and normalized hashes are both retained; no other output content is filtered.
- v24.21.0; darwin/arm64; Apple M4 Pro. One Mac M4 Pro environment; no cross-platform claim.
- After all 20 intended pairs completed, an accidental duplicate warmup loop ran four additional one-sample invocations. They are archived under `raw-runs/excluded-duplicate-warmups/` and excluded. A duplicate pair-1 baseline runner was then interrupted before a complete result was appended; it is also excluded. The canonical aggregate contains only the initial four warmups and the intended 20 measured pairs. Original warmup invocation JSON/CSV were overwritten by the duplicate warmups; the original warmup sample values are preserved in the canonical aggregate JSON/CSV.
- This is a cumulative source-revision comparison of the selected CLI routes; it does not isolate individual changes. No 111-route suite or composite ratio is claimed.

Measured invocation JSONs are linked by exact runner label and cross-checked against all 11 route IDs, baseline/current bundle hashes, pair numbers, elapsed/setup values, exits, args, byte counts, and raw/normalized stdout/stderr hashes. The first four warmup invocation files were overwritten by the excluded duplicate warmups; their values are retained in the canonical aggregate.

## Raw artifacts

- [Sample-level JSON](workflow-cli-cumulative-2026-09-30.json) · [CSV](workflow-cli-cumulative-2026-09-30.csv) · [paired runner](../workflow-cli-cumulative-2026-09-30.mjs) · [measurement runner](../../scripts/bench/cli/measure-workflow-cli-cumulative.mjs)
- [Preserved first-pass state](workflow-cli-cumulative-2026-09-30-preserved-first-pass.json) · [preflight JSON](preflight/workflow-cli-cumulative-preflight-baseline.json), [candidate preflight](preflight/workflow-cli-cumulative-preflight-current.json)
