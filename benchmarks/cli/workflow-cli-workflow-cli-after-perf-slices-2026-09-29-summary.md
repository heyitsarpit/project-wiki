Workflow CLI benchmark: workflow-cli-after-perf-slices-2026-09-29
Status: complete
Fixture: /tmp/workflow-cli-bench.R2NpxP
CLI: /Users/arpit/Developer/spec/dist/workflow-cli.js
CLI SHA-256: 5f1cf1daa2abadbd23d9d1f9b732b9c233425bee153275fed5225280c1255079
Legacy CLI: /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/cli.js
Legacy CLI SHA-256: 2a704356df51c72100d22364d16501cceb7695719ccb3c241e38dc2c155043dd
CLI limitation: package.json declares /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli/workflow-cli.mjs, which is absent; benchmarking the emitted entry /Users/arpit/Developer/spec/dist/workflow-cli.js directly.
Revision: 5521752705b3c0a10e229ce7899d115fe3f8ab66
Dataset SHA-256: 35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33
Command: `node /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/scripts/bench/cli/measure-workflow-cli.mjs --root /tmp/workflow-cli-bench.R2NpxP --output-dir /Users/arpit/Developer/spec/benchmarks/cli --repetitions 7 --warmups 2 --timeout-ms 120000 --label workflow-cli-after-perf-slices-2026-09-29`
Runtime: Node v24.21.0 on darwin/arm64
Repetitions: 7; warmups: 2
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
| query-list-task-filters | query | argv | complete | 0 | 7 | 284.572 | 345.546 | 7 | 7 |
| query-show-task | query | argv | complete | 0 | 7 | 297.175 | 306.237 | 7 | 7 |
| repair-format-check | repair | argv | complete | 1 | 7 | 290.197 | 297.744 | 7 | 0 |
| repair-format-check-targeted | repair | argv | complete | 1 | 7 | 282.834 | 286.286 | 7 | 0 |
| repair-format-write | repair | argv | complete | 0 | 7 | 689.709 | 714.990 | 7 | 7 |
| repair-format-write-targeted | repair | argv | complete | 0 | 7 | 458.595 | 469.128 | 7 | 7 |
| data-import-dry-run | data | argv | complete | 0 | 7 | 381.682 | 388.986 | 7 | 7 |
| write-link-parent-add | write | argv | complete | 0 | 7 | 397.882 | 482.349 | 7 | 7 |

Slowest completed routes by median
-----------------------------------
1. repair-format-write: 689.709 ms (expected exit 0)
2. repair-format-write-targeted: 458.595 ms (expected exit 0)
3. write-link-parent-add: 397.882 ms (expected exit 0)
4. data-import-dry-run: 381.682 ms (expected exit 0)
5. query-show-task: 297.175 ms (expected exit 0)
6. repair-format-check: 290.197 ms (expected exit 1)
7. query-list-task-filters: 284.572 ms (expected exit 0)
8. repair-format-check-targeted: 282.834 ms (expected exit 1)

Each sample records exit status, output byte counts, and SHA-256 hashes. Only unexpected exits include the first 2 KiB of stdout/stderr. Copy/preparation duration is reported separately and is not part of CLI elapsed time.
