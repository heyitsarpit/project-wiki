# Full CLI matrix after lazy format projection

## Run

- Candidate source revision: `f88d9cf7330bf24e88082e95b720e865d0bd5f21` (`f88d9cf`, over `ddbabb3`). The emitted CLI was rebuilt with `nub run build` before measurement.
- Candidate CLI entry: `dist/workflow-cli.js`; SHA-256: `5f1cf1daa2abadbd23d9d1f9b732b9c233425bee153275fed5225280c1255079`.
- Comparison baseline: the existing `workflow-cli-before.json`, source revision `bd8df745024502f25d48e62d2776a16d85938164`; baseline CLI SHA-256: `5d9ff6651989748249db2f48b3ff3c42b28e135241824890365e2de135404618`.
- Runtime: Node `v24.21.0`, `darwin/arm64`.
- Fixture: `/tmp/workflow-cli-bench.R2NpxP`, 69 files. Its recomputed SHA-256 is `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`, matching the baseline and requested digest.
- Parameters: one warmup and three measured repetitions per route; 120,000 ms timeout.
- Benchmark command:

  ```sh
  node scripts/bench/cli/measure-workflow-cli.mjs \
    --root /tmp/workflow-cli-bench.R2NpxP \
    --output-dir benchmarks/cli/lazy-format-projection-2026-09-29 \
    --cli dist/workflow-cli.js \
    --repetitions 3 --warmups 1 --timeout-ms 120000 \
    --label after-lazy-format-projection-2026-09-29
  ```

- Measurement wall time: `177.636 s` (2 min 57.636 s). The harness includes Node startup and CLI work in each route duration; fixture copies and per-sample setup are excluded.

## Route coverage and exits

The candidate completed all `111/111` routes. Route IDs, family, invocation mode, and expected exit codes match the baseline exactly: no route IDs were omitted or added. This is `111` warmups plus `333` measured samples, or `444` paired samples including warmups.

All measured exits matched expectations. The six routes expected to return exit code `1` were:

- `legacy-format-spec-check`
- `legacy-format-markdown-check`
- `repair-format-check`
- `protocol-repair-format-check`
- `repair-format-check-targeted`
- `protocol-repair-format-check-targeted`

Each returned the expected exit code in all three measured repetitions. That is 18 expected nonzero measured exits, plus six expected nonzero warmups. The remaining 105 routes returned exit code `0` in every sample. No unexpected exits or setup failures occurred.

The matrix has the same four coverage omissions as the baseline:

- `--help` and `--version` are argv-only process controls, without a repository root or JSON flags.
- Legacy file routes are argv-only and have no stdin JSON protocol.
- `data export --output` is argv-only; the `data.export` protocol covers stdout export but has no output-path input.
- Human-readable presentation is omitted for workflow operations; those routes run with `--json`.

## Timing comparison

Values below sum each route's median of three measured invocations. The speedup is `before / after`; values above `1.000×` mean lower elapsed time after. This gives each route one equal contribution and is not the benchmark's wall time.

| Family | Routes | Before sum of route medians (ms) | After sum of route medians (ms) | Speedup |
|---|---:|---:|---:|---:|
| check | 4 | 1,106.221 | 1,073.833 | 1.030× |
| control | 2 | 307.273 | 323.120 | 0.951× |
| data | 7 | 2,504.412 | 2,402.930 | 1.042× |
| legacy-file | 10 | 1,538.674 | 1,602.808 | 0.960× |
| query | 28 | 8,105.119 | 7,802.337 | 1.039× |
| repair | 20 | 7,572.556 | 7,317.003 | 1.035× |
| write | 40 | 15,895.853 | 14,235.106 | 1.117× |
| **all routes** | **111** | **37,030.108** | **34,757.137** | **1.065×** |

Across all routes, the average route median fell from `333.605 ms` to `313.127 ms` (6.1% lower). `write` was the fastest family at `1.117×`; `control` and `legacy-file` were slower at `0.951×` and `0.960×`. The aggregate does not support a 10× claim. P95 is not reported because each route has only three measured samples.

This comparison pairs the requested existing baseline with the candidate revision above. Since the baseline and candidate revisions and CLI hashes differ, these measurements describe the full span between the two CLI artifacts and do not isolate the effect of the lazy format projection by itself.

## Output parity

The comparison paired all 444 samples. Exit status matched for `444/444`; stderr byte counts and hashes matched for `444/444`. Stdout byte counts matched for `400/444`; stdout SHA-256 matched for `56/444`. Combined stdout/stderr hashes therefore also matched for `56/444`.

Exactly `97` routes differed in all four sample hashes (warmup plus three measured samples); the other `14` routes matched all four. Hash-mismatch counts by family were: check `4`, control `1`, data `6`, legacy-file `4`, query `28`, repair `14`, and write `40`. The exact per-route parity counts are in [the comparison CSV](workflow-cli-comparison.csv). The 14 routes with all four hashes equal were `cli-version`, `legacy-parse-spec`, `legacy-check-spec`, `legacy-format-spec-stdout`, `legacy-parse-markdown`, `legacy-check-markdown`, `legacy-format-markdown`, `repair-format-check`, `repair-format-check-targeted`, `repair-format-write`, `repair-format-write-targeted`, `repair-index-dry-run`, `repair-index-write`, and `data-export-stdout`.

Stdout byte counts differed in all four samples for these 11 routes: `cli-help`, `data-import-dry-run`, `protocol-data-import-dry-run`, `data-import-write`, `protocol-data-import-write`, `write-create-plan`, `protocol-write-create-plan`, `write-create-epic`, `protocol-write-create-epic`, `write-create-spec`, and `protocol-write-create-spec`. For the other 86 routes with hash mismatches, stdout byte counts matched in all four samples. Successful output payloads were not retained, so the hash differences cannot be attributed or judged for semantic equivalence from these artifacts alone.

## Artifacts

- [Raw JSON](workflow-cli-after-lazy-format-projection-2026-09-29.json)
- [Raw CSV](workflow-cli-after-lazy-format-projection-2026-09-29.csv)
- [Harness summary](workflow-cli-after-lazy-format-projection-2026-09-29-summary.md)
- [Comparison Markdown](workflow-cli-comparison.md)
- [Per-route comparison CSV](workflow-cli-comparison.csv)
