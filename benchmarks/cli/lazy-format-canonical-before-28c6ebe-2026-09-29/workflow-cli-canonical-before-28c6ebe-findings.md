# Canonical pre-optimization CLI comparison

## Inputs and provenance

- Baseline label: `workflow-cli-before-28c6ebe`, from the existing `workflow-cli-workflow-cli-before-28c6ebe.json` and its summary.
- Baseline CLI source: `/Users/arpit/.codex/worktrees/analysis-path/spec` was clean at `28c6ebe931e8de9af7f4083161183dcee3cb3690`. Its emitted `dist/workflow-cli/workflow-cli.mjs` has SHA-256 `9f55948e0636faa2d6b42297a52bbaa2fd77de90f05841acd6928b3c7a5bf268`, matching the baseline JSON and summary. The baseline JSON's `revision` (`5521752705b3c0a10e229ce7899d115fe3f8ab66`) is the benchmark harness checkout revision, not the measured CLI source revision.
- Candidate CLI source revision: `f88d9cf7330bf24e88082e95b720e865d0bd5f21`. The saved after run records `dist/workflow-cli.js`, SHA-256 `5f1cf1daa2abadbd23d9d1f9b732b9c233425bee153275fed5225280c1255079`.
- The recorded entry paths differ: baseline used the emitted `workflow-cli.mjs`; candidate used `workflow-cli.js`. Both summaries say the declared package-bin entry was absent, so these emitted files were invoked directly. The exact binary provenance is verified above, but the entry artifact form differs.
- Legacy CLI SHA-256 is the same in both runs: `64565ce4fd46783f19020cc86e0837f30b090982baa91479151ad93192d3238b`.
- Fixture SHA-256 is identical: `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33` (69 files).
- Runtime matches: Node `v24.21.0`, `darwin/arm64`; both runs have three measured repetitions, one warmup, and a 120,000 ms timeout.

No timed routes were rerun for this comparison. The saved candidate JSON was compared with the canonical baseline JSON using the repository comparison harness:

```sh
node scripts/bench/cli/compare-workflow-cli.mjs \
  --before /Users/arpit/Developer/spec/benchmarks/cli/workflow-cli-workflow-cli-before-28c6ebe.json \
  --after benchmarks/cli/lazy-format-projection-2026-09-29/workflow-cli-after-lazy-format-projection-2026-09-29.json \
  --output-dir benchmarks/cli/lazy-format-canonical-before-28c6ebe-2026-09-29 \
  --repetitions 3
```

## Coverage and outcomes

All `111` route IDs match, with no added or omitted routes. Family, invocation mode, expected exit code, warmup, and measured sample sets also match. Both runs completed all routes. All measured exits matched expectations. The six routes that intentionally return exit code `1` are `legacy-format-spec-check`, `legacy-format-markdown-check`, `repair-format-check`, `protocol-repair-format-check`, `repair-format-check-targeted`, and `protocol-repair-format-check-targeted`.

The same four operation variants are omitted from both matrices: root help/version have no repository root or JSON flags; legacy file routes have no stdin protocol; `data export --output` has no protocol equivalent; and human-readable workflow presentation is not measured because workflow routes use `--json`.

## Speedups

For each route, speedup is `baseline median / candidate median`. The aggregate `median route speedup` is the median of those 111 route-level ratios, matching the statistic used in the existing performance report. Family speedups use the median route-level ratio within that family.

| Family | Routes | Median route speedup | Routes faster / slower |
|---|---:|---:|---:|
| check | 4 | 3.905× | 4 / 0 |
| control | 2 | 0.982× | 0 / 2 |
| data | 7 | 4.937× | 7 / 0 |
| legacy-file | 10 | 1.022× | 7 / 3 |
| query | 28 | 4.033× | 28 / 0 |
| repair | 20 | 4.068× | 20 / 0 |
| write | 40 | 5.073× | 40 / 0 |
| **all routes** | **111** | **3.969×** | **106 / 5** |

As a separate additive summary, the sum of all route medians falls from `147,715.978 ms` to `34,757.137 ms`, a `4.250×` ratio. The corresponding average route median is `1,330.775 ms` before and `313.127 ms` after. The fastest route-level ratio is `6.513×` for `protocol-repair-format-write-targeted`; the slowest is `0.973×` for `cli-help`. Neither the aggregate nor any individual route supports a 10× claim.

This is the canonical before-optimization baseline compared with the saved candidate after run. It spans the changes between the two measured CLI artifacts and does not isolate the lazy format projection alone; the entry artifact form also differs as described above.

## Output parity

Across `444` paired samples, exit status matched for `444/444`; stderr byte counts and SHA-256 matched for `444/444`. Stdout byte counts matched for `404/444`; stdout SHA-256 matched for `60/444`. Combined stdout/stderr hashes therefore matched for `60/444` samples.

`96` routes differ in all four sample hashes (one warmup and three measured samples); `15` routes match in all four. Hash-mismatch route counts by family are check `4`, data `6`, legacy-file `4`, query `28`, repair `14`, and write `40`; control has no hash-mismatching routes. Stdout byte counts differ in all four samples for these 10 routes: `data-import-dry-run`, `protocol-data-import-dry-run`, `data-import-write`, `protocol-data-import-write`, `write-create-plan`, `protocol-write-create-plan`, `write-create-epic`, `protocol-write-create-epic`, `write-create-spec`, and `protocol-write-create-spec`. The other 86 hash-mismatching routes have equal stdout byte counts in all four samples. Successful output bodies were not retained, so hash differences cannot be attributed or judged for semantic equivalence from these artifacts alone. The [comparison CSV](workflow-cli-comparison.csv) gives parity counts for every route.

## Artifacts

- [Route comparison Markdown](workflow-cli-comparison.md)
- [Per-route comparison CSV](workflow-cli-comparison.csv)
