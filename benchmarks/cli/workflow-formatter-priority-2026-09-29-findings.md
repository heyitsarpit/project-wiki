# Workflow artifact formatter CLI benchmark

Current checkout: `28c6ebe931e8de9af7f4083161183dcee3cb3690`. Runtime: Node `v24.21.0`, macOS `darwin/arm64`, Apple M4 Pro, 24 GiB RAM. Timings include a fresh Node process and the workflow CLI; large-fixture copy/setup is outside the timed interval. No source files were changed.

| Fixture / command | Input | Reps + warmup | Median | p95 |
|---|---:|---:|---:|---:|
| Small full `repair format --check` | 6 artifacts, 76 lines, 2,283 bytes, 4 references | 5 + 1 | 172.279 ms | 175.272 ms |
| Small full `repair format --write` | same; fresh disposable copy per sample | 3 + 1 | 201.351 ms | 202.006 ms |
| Stress full `repair format --check` | 66 artifacts, 25,746 lines, 3,331 references; 1,262,739 bytes across 69 fixture files | 5 + 1 | 1,043.521 ms | 1,057.202 ms |
| Stress targeted Spec `repair format --check` | same repository, one Spec target | 5 + 1 | 1,030.031 ms | 1,065.771 ms |

P95 uses nearest rank. With five samples, p95 is the maximum observed sample; with three samples, it is also the maximum. All check samples returned the expected exit code 1 because the fixture needs formatting; the repository check itself passes. Small write returned exit 0 on all samples. The large write route was not measured after reducing the original long matrix. No in-process formatter-only timing was collected.

The small fixture is `test/fixtures/cli/input/repair-cleanup-repository` copied to `/tmp/spec-formatter-small.hN3XqJ`; it contains a fenced-Spec Markdown note that the repository formatter also visits. The stress fixture is the existing generated repository at `/tmp/workflow-cli-bench.R2NpxP` (SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`). Both passed `workflow check` before timing.

Commands:

```sh
node dist/workflow-cli.js repair format --root /tmp/spec-formatter-small.hN3XqJ --check
node dist/workflow-cli.js repair format --root <fresh-copy> --write
node scripts/bench/cli/measure-workflow-cli.mjs --root /tmp/workflow-cli-bench.R2NpxP --output-dir benchmarks/cli --repetitions 5 --warmups 1 --timeout-ms 120000 --label workflow-formatter-priority-2026-09-29 --case repair-format-check --case repair-format-check-targeted
```

The targeted and full stress checks are similar at this sample size; this CLI analyzes repository candidates before selecting a target. The measurement supports budgeting roughly 0.17 seconds for this small check fixture and about 1.0 seconds for the 66-artifact stress check on this machine. It does not establish an optimization target.

Raw samples: [small JSON](workflow-formatter-small-2026-09-29.json), [stress CLI JSON](workflow-cli-workflow-formatter-priority-2026-09-29.json), and [stress CSV](workflow-cli-workflow-formatter-priority-2026-09-29.csv). The harness summary is [here](workflow-cli-workflow-formatter-priority-2026-09-29-summary.md).
