Workflow CLI benchmark: cumulative-measured-03-current
Status: complete
Fixture: /private/tmp/workflow-cli-cumulative-fixture-20260930
CLI: /private/tmp/spec-cumulative-20260930-current/dist/workflow-cli/workflow-cli-bootstrap.mjs
CLI SHA-256: b4777e02e73010e780be1ed0c02639b45a81fac65cef13edadb92bf8f63e7a91
Legacy CLI: /private/tmp/spec-cumulative-20260930-output/dist/cli.js
Legacy CLI SHA-256: unavailable
CLI limitation: package.json declares /private/tmp/spec-cumulative-20260930-output/dist/workflow-cli/workflow-cli-bootstrap.mjs, which is absent; benchmarking the emitted entry /private/tmp/spec-cumulative-20260930-current/dist/workflow-cli/workflow-cli-bootstrap.mjs directly.
Revision: cb82f73dec4c60f9efd0fd6040b8b7791cb7936f
Dataset SHA-256: 35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33
Command: `node /private/tmp/spec-cumulative-20260930-output/scripts/bench/cli/measure-workflow-cli-cumulative.mjs --root /private/tmp/workflow-cli-cumulative-fixture-20260930 --output-dir /private/tmp/spec-cumulative-20260930-output/benchmarks/cli/cumulative-2026-09-30/raw-runs --repetitions 1 --warmups 0 --timeout-ms 120000 --label cumulative-measured-03-current`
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
| check-root-flag | check | argv | complete | 0 | 1 | 259.640 | — | 1 | 1 |
| cli-help | control | argv | complete | 0 | 1 | 20.235 | — | 1 | 1 |
| cli-version | control | argv | complete | 0 | 1 | 20.948 | — | 1 | 1 |
| query-list-task | query | argv | complete | 0 | 1 | 272.661 | — | 1 | 1 |
| query-show-task | query | argv | complete | 0 | 1 | 261.693 | — | 1 | 1 |
| query-next | query | argv | complete | 0 | 1 | 261.042 | — | 1 | 1 |
| repair-format-check | repair | argv | complete | 1 | 1 | 260.644 | — | 1 | 0 |
| repair-format-check-targeted | repair | argv | complete | 1 | 1 | 237.887 | — | 1 | 0 |
| repair-format-write | repair | argv | complete | 0 | 1 | 629.923 | — | 1 | 1 |
| repair-format-write-targeted | repair | argv | complete | 0 | 1 | 294.151 | — | 1 | 1 |
| repair-migrate-spec-refs-dry-run | repair | argv | complete | 0 | 1 | 280.523 | — | 1 | 1 |

Slowest completed routes by median
-----------------------------------
1. repair-format-write: 629.923 ms (expected exit 0)
2. repair-format-write-targeted: 294.151 ms (expected exit 0)
3. repair-migrate-spec-refs-dry-run: 280.523 ms (expected exit 0)
4. query-list-task: 272.661 ms (expected exit 0)
5. query-show-task: 261.693 ms (expected exit 0)
6. query-next: 261.042 ms (expected exit 0)
7. repair-format-check: 260.644 ms (expected exit 1)
8. check-root-flag: 259.640 ms (expected exit 0)
9. repair-format-check-targeted: 237.887 ms (expected exit 1)
10. cli-version: 20.948 ms (expected exit 0)

Each sample records exit status, output byte counts, and SHA-256 hashes. Only unexpected exits include the first 2 KiB of stdout/stderr. Copy/preparation duration is reported separately and is not part of CLI elapsed time.
