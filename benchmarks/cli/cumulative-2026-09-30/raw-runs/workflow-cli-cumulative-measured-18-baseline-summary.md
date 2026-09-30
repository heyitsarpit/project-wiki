Workflow CLI benchmark: cumulative-measured-18-baseline
Status: complete
Fixture: /private/tmp/workflow-cli-cumulative-fixture-20260930
CLI: /private/tmp/spec-cumulative-20260930-baseline/dist/workflow-cli/workflow-cli.mjs
CLI SHA-256: 9f55948e0636faa2d6b42297a52bbaa2fd77de90f05841acd6928b3c7a5bf268
Legacy CLI: /private/tmp/spec-cumulative-20260930-output/dist/cli.js
Legacy CLI SHA-256: unavailable
CLI limitation: package.json declares /private/tmp/spec-cumulative-20260930-output/dist/workflow-cli/workflow-cli-bootstrap.mjs, which is absent; benchmarking the emitted entry /private/tmp/spec-cumulative-20260930-baseline/dist/workflow-cli/workflow-cli.mjs directly.
Revision: cb82f73dec4c60f9efd0fd6040b8b7791cb7936f
Dataset SHA-256: 35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33
Command: `node /private/tmp/spec-cumulative-20260930-output/scripts/bench/cli/measure-workflow-cli-cumulative.mjs --root /private/tmp/workflow-cli-cumulative-fixture-20260930 --output-dir /private/tmp/spec-cumulative-20260930-output/benchmarks/cli/cumulative-2026-09-30/raw-runs --repetitions 1 --warmups 0 --timeout-ms 120000 --label cumulative-measured-18-baseline`
Runtime: Node v24.21.0 on darwin/arm64
Repetitions: 1; warmups: 0
Timing: includes Node startup and the CLI process; excludes fixture copy, state setup, and action preparation.
P95: nearest-rank; emitted for cases with at least 5 measured samples.
Presentation note: workflow routes use --json; text formatting is outside this operation matrix except for the explicit legacy file routes.
Link relations: parent, blocked-by, derives-from, satisfies, spec-trace (add/remove via argv and stdin JSON protocol).
Coverage omissions:
- --help and --version are argv-only process controls; no repository root or JSON flags are passed.
- Legacy file routes are argv-only and have no stdin JSON protocol.
- data export --output is argv-only; data.export protocol covers stdout export but has no output-path input.
- Human-readable presentation for workflow operations is omitted; workflow action routes run with --json.

Dataset dimensions
-------------------
- files: 69
- artifactFiles: 66
- lines: 25746
- references: 3331
- plans: 9
- epics: 8
- phases: 32
- tasks: 1025
- regularTasks: 1024
- specs: 17
- tombstones: 1
- outcomesInLargePlan: 1024

Action results
--------------
| Case | Family | Route | State | Expected exit | n | Median ms | p95 ms | Expected | Exit 0 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| check-root-flag | check | argv | complete | 0 | 1 | 1093.064 | — | 1 | 1 |
| cli-help | control | argv | complete | 0 | 1 | 161.818 | — | 1 | 1 |
| cli-version | control | argv | complete | 0 | 1 | 165.360 | — | 1 | 1 |
| query-list-task | query | argv | complete | 0 | 1 | 1129.141 | — | 1 | 1 |
| query-show-task | query | argv | complete | 0 | 1 | 1105.536 | — | 1 | 1 |
| query-next | query | argv | complete | 0 | 1 | 1118.499 | — | 1 | 1 |
| repair-format-check | repair | argv | complete | 1 | 1 | 1080.275 | — | 1 | 0 |
| repair-format-check-targeted | repair | argv | complete | 1 | 1 | 1105.727 | — | 1 | 0 |
| repair-format-write | repair | argv | complete | 0 | 1 | 3093.860 | — | 1 | 1 |
| repair-format-write-targeted | repair | argv | complete | 0 | 1 | 2852.286 | — | 1 | 1 |
| repair-migrate-spec-refs-dry-run | repair | argv | complete | 0 | 1 | 2008.164 | — | 1 | 1 |

Slowest completed routes by median
-----------------------------------
1. repair-format-write: 3093.860 ms (expected exit 0)
2. repair-format-write-targeted: 2852.286 ms (expected exit 0)
3. repair-migrate-spec-refs-dry-run: 2008.164 ms (expected exit 0)
4. query-list-task: 1129.141 ms (expected exit 0)
5. query-next: 1118.499 ms (expected exit 0)
6. repair-format-check-targeted: 1105.727 ms (expected exit 1)
7. query-show-task: 1105.536 ms (expected exit 0)
8. check-root-flag: 1093.064 ms (expected exit 0)
9. repair-format-check: 1080.275 ms (expected exit 1)
10. cli-version: 165.360 ms (expected exit 0)

Each sample records exit status, output byte counts, and SHA-256 hashes. Only unexpected exits include the first 2 KiB of stdout/stderr. Copy/preparation duration is reported separately and is not part of CLI elapsed time.
