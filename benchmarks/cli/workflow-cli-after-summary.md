Workflow CLI benchmark: after
Status: complete
Fixture: /tmp/workflow-cli-bench.R2NpxP
CLI: /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli.js
CLI SHA-256: 5d9ff6651989748249db2f48b3ff3c42b28e135241824890365e2de135404618
Legacy CLI: /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/cli.js
Legacy CLI SHA-256: 2a704356df51c72100d22364d16501cceb7695719ccb3c241e38dc2c155043dd
CLI limitation: package.json declares /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli/workflow-cli.mjs, which is absent; benchmarking the emitted entry /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli.js directly.
Revision: 32af92add3187a4f268a20297e938a8217dd8b0a
Dataset SHA-256: 35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33
Command: `node /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/scripts/bench/cli/measure-workflow-cli.mjs --root /tmp/workflow-cli-bench.R2NpxP --output-dir /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/benchmarks/cli --repetitions 3 --warmups 1 --timeout-ms 120000 --label after`
Runtime: Node v24.21.0 on darwin/arm64
Repetitions: 3; warmups: 1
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
| check-root-flag | check | argv | complete | 0 | 3 | 255.625 | — | 3 | 3 |
| protocol-check-root-flag | check | protocol | complete | 0 | 3 | 249.212 | — | 3 | 3 |
| check-positional-root | check | argv | complete | 0 | 3 | 250.540 | — | 3 | 3 |
| protocol-check-positional-root | check | protocol | complete | 0 | 3 | 251.082 | — | 3 | 3 |
| cli-help | control | argv | complete | 0 | 3 | 153.192 | — | 3 | 3 |
| cli-version | control | argv | complete | 0 | 3 | 152.977 | — | 3 | 3 |
| legacy-parse-spec | legacy-file | legacy | complete | 0 | 3 | 149.480 | — | 3 | 3 |
| legacy-check-spec | legacy-file | legacy | complete | 0 | 3 | 147.291 | — | 3 | 3 |
| legacy-format-spec-check | legacy-file | legacy | complete | 1 | 3 | 146.122 | — | 3 | 0 |
| legacy-format-spec-stdout | legacy-file | legacy | complete | 0 | 3 | 148.191 | — | 3 | 3 |
| legacy-format-spec-write | legacy-file | legacy | complete | 0 | 3 | 192.573 | — | 3 | 3 |
| legacy-parse-markdown | legacy-file | legacy | complete | 0 | 3 | 147.427 | — | 3 | 3 |
| legacy-check-markdown | legacy-file | legacy | complete | 0 | 3 | 146.625 | — | 3 | 3 |
| legacy-format-markdown | legacy-file | legacy | complete | 0 | 3 | 149.488 | — | 3 | 3 |
| legacy-format-markdown-check | legacy-file | legacy | complete | 1 | 3 | 150.528 | — | 3 | 0 |
| legacy-format-markdown-write | legacy-file | legacy | complete | 0 | 3 | 156.166 | — | 3 | 3 |
| query-list-task | query | argv | complete | 0 | 3 | 266.469 | — | 3 | 3 |
| protocol-query-list-task | query | protocol | complete | 0 | 3 | 264.997 | — | 3 | 3 |
| query-list-task-ready | query | argv | complete | 0 | 3 | 270.112 | — | 3 | 3 |
| protocol-query-list-task-ready | query | protocol | complete | 0 | 3 | 265.329 | — | 3 | 3 |
| query-list-task-blocked | query | argv | complete | 0 | 3 | 262.067 | — | 3 | 3 |
| protocol-query-list-task-blocked | query | protocol | complete | 0 | 3 | 260.000 | — | 3 | 3 |
| query-list-task-filters | query | argv | complete | 0 | 3 | 256.669 | — | 3 | 3 |
| protocol-query-list-task-filters | query | protocol | complete | 0 | 3 | 252.560 | — | 3 | 3 |
| query-list-epic | query | argv | complete | 0 | 3 | 254.874 | — | 3 | 3 |
| protocol-query-list-epic | query | protocol | complete | 0 | 3 | 252.145 | — | 3 | 3 |
| query-show-task | query | argv | complete | 0 | 3 | 258.107 | — | 3 | 3 |
| protocol-query-show-task | query | protocol | complete | 0 | 3 | 252.355 | — | 3 | 3 |
| query-show-task-tree | query | argv | complete | 0 | 3 | 257.052 | — | 3 | 3 |
| protocol-query-show-task-tree | query | protocol | complete | 0 | 3 | 256.238 | — | 3 | 3 |
| query-show-task-why | query | argv | complete | 0 | 3 | 256.640 | — | 3 | 3 |
| protocol-query-show-task-why | query | protocol | complete | 0 | 3 | 261.794 | — | 3 | 3 |
| query-show-phase | query | argv | complete | 0 | 3 | 259.983 | — | 3 | 3 |
| protocol-query-show-phase | query | protocol | complete | 0 | 3 | 274.495 | — | 3 | 3 |
| query-show-phase-tree | query | argv | complete | 0 | 3 | 258.552 | — | 3 | 3 |
| protocol-query-show-phase-tree | query | protocol | complete | 0 | 3 | 257.962 | — | 3 | 3 |
| query-show-epic | query | argv | complete | 0 | 3 | 256.571 | — | 3 | 3 |
| protocol-query-show-epic | query | protocol | complete | 0 | 3 | 254.164 | — | 3 | 3 |
| query-show-epic-tree | query | argv | complete | 0 | 3 | 262.342 | — | 3 | 3 |
| protocol-query-show-epic-tree | query | protocol | complete | 0 | 3 | 258.444 | — | 3 | 3 |
| query-next | query | argv | complete | 0 | 3 | 260.400 | — | 3 | 3 |
| protocol-query-next | query | protocol | complete | 0 | 3 | 258.523 | — | 3 | 3 |
| query-next-epic | query | argv | complete | 0 | 3 | 262.037 | — | 3 | 3 |
| protocol-query-next-epic | query | protocol | complete | 0 | 3 | 259.637 | — | 3 | 3 |
| repair-format-check | repair | argv | complete | 1 | 3 | 252.480 | — | 3 | 0 |
| protocol-repair-format-check | repair | protocol | complete | 1 | 3 | 252.376 | — | 3 | 0 |
| repair-format-check-targeted | repair | argv | complete | 1 | 3 | 252.439 | — | 3 | 0 |
| protocol-repair-format-check-targeted | repair | protocol | complete | 1 | 3 | 250.196 | — | 3 | 0 |
| repair-format-write | repair | argv | complete | 0 | 3 | 630.468 | — | 3 | 3 |
| protocol-repair-format-write | repair | protocol | complete | 0 | 3 | 629.312 | — | 3 | 3 |
| repair-format-write-targeted | repair | argv | complete | 0 | 3 | 388.453 | — | 3 | 3 |
| protocol-repair-format-write-targeted | repair | protocol | complete | 0 | 3 | 386.288 | — | 3 | 3 |
| repair-index-dry-run | repair | argv | complete | 0 | 3 | 269.309 | — | 3 | 3 |
| protocol-repair-index-dry-run | repair | protocol | complete | 0 | 3 | 268.063 | — | 3 | 3 |
| repair-cleanup-dry-run | repair | argv | complete | 0 | 3 | 276.458 | — | 3 | 3 |
| protocol-repair-cleanup-dry-run | repair | protocol | complete | 0 | 3 | 275.562 | — | 3 | 3 |
| repair-migrate-spec-refs-dry-run | repair | argv | complete | 0 | 3 | 343.430 | — | 3 | 3 |
| protocol-repair-migrate-spec-refs-dry-run | repair | protocol | complete | 0 | 3 | 342.561 | — | 3 | 3 |
| repair-index-write | repair | argv | complete | 0 | 3 | 296.938 | — | 3 | 3 |
| protocol-repair-index-write | repair | protocol | complete | 0 | 3 | 297.998 | — | 3 | 3 |
| repair-cleanup-write | repair | argv | complete | 0 | 3 | 303.618 | — | 3 | 3 |
| protocol-repair-cleanup-write | repair | protocol | complete | 0 | 3 | 300.585 | — | 3 | 3 |
| repair-migrate-spec-refs-write | repair | argv | complete | 0 | 3 | 364.809 | — | 3 | 3 |
| protocol-repair-migrate-spec-refs-write | repair | protocol | complete | 0 | 3 | 346.413 | — | 3 | 3 |
| data-export-stdout | data | argv | complete | 0 | 3 | 270.006 | — | 3 | 3 |
| protocol-data-export-stdout | data | protocol | complete | 0 | 3 | 265.674 | — | 3 | 3 |
| data-export-file | data | argv | complete | 0 | 3 | 268.488 | — | 3 | 3 |
| data-import-dry-run | data | argv | complete | 0 | 3 | 336.823 | — | 3 | 3 |
| protocol-data-import-dry-run | data | protocol | complete | 0 | 3 | 342.715 | — | 3 | 3 |
| data-import-write | data | argv | complete | 0 | 3 | 357.432 | — | 3 | 3 |
| protocol-data-import-write | data | protocol | complete | 0 | 3 | 354.874 | — | 3 | 3 |
| write-create-plan | write | argv | complete | 0 | 3 | 293.902 | — | 3 | 3 |
| protocol-write-create-plan | write | protocol | complete | 0 | 3 | 289.485 | — | 3 | 3 |
| write-create-epic | write | argv | complete | 0 | 3 | 292.844 | — | 3 | 3 |
| protocol-write-create-epic | write | protocol | complete | 0 | 3 | 290.955 | — | 3 | 3 |
| write-create-phase | write | argv | complete | 0 | 3 | 294.134 | — | 3 | 3 |
| protocol-write-create-phase | write | protocol | complete | 0 | 3 | 290.101 | — | 3 | 3 |
| write-create-task | write | argv | complete | 0 | 3 | 289.872 | — | 3 | 3 |
| protocol-write-create-task | write | protocol | complete | 0 | 3 | 288.512 | — | 3 | 3 |
| write-create-spec | write | argv | complete | 0 | 3 | 303.035 | — | 3 | 3 |
| protocol-write-create-spec | write | protocol | complete | 0 | 3 | 303.045 | — | 3 | 3 |
| write-edit-plan | write | argv | complete | 0 | 3 | 300.202 | — | 3 | 3 |
| protocol-write-edit-plan | write | protocol | complete | 0 | 3 | 296.421 | — | 3 | 3 |
| write-edit-epic | write | argv | complete | 0 | 3 | 303.021 | — | 3 | 3 |
| protocol-write-edit-epic | write | protocol | complete | 0 | 3 | 292.157 | — | 3 | 3 |
| write-edit-phase | write | argv | complete | 0 | 3 | 294.075 | — | 3 | 3 |
| protocol-write-edit-phase | write | protocol | complete | 0 | 3 | 294.633 | — | 3 | 3 |
| write-edit-task | write | argv | complete | 0 | 3 | 297.361 | — | 3 | 3 |
| protocol-write-edit-task | write | protocol | complete | 0 | 3 | 293.933 | — | 3 | 3 |
| write-edit-spec | write | argv | complete | 0 | 3 | 293.778 | — | 3 | 3 |
| protocol-write-edit-spec | write | protocol | complete | 0 | 3 | 288.916 | — | 3 | 3 |
| write-link-parent-add | write | argv | complete | 0 | 3 | 353.328 | — | 3 | 3 |
| protocol-write-link-parent-add | write | protocol | complete | 0 | 3 | 351.117 | — | 3 | 3 |
| write-link-parent-remove | write | argv | complete | 0 | 3 | 360.368 | — | 3 | 3 |
| protocol-write-link-parent-remove | write | protocol | complete | 0 | 3 | 361.880 | — | 3 | 3 |
| write-link-blocked-by-add | write | argv | complete | 0 | 3 | 362.263 | — | 3 | 3 |
| protocol-write-link-blocked-by-add | write | protocol | complete | 0 | 3 | 360.314 | — | 3 | 3 |
| write-link-blocked-by-remove | write | argv | complete | 0 | 3 | 354.268 | — | 3 | 3 |
| protocol-write-link-blocked-by-remove | write | protocol | complete | 0 | 3 | 352.200 | — | 3 | 3 |
| write-link-derives-from-add | write | argv | complete | 0 | 3 | 363.927 | — | 3 | 3 |
| protocol-write-link-derives-from-add | write | protocol | complete | 0 | 3 | 363.873 | — | 3 | 3 |
| write-link-derives-from-remove | write | argv | complete | 0 | 3 | 357.380 | — | 3 | 3 |
| protocol-write-link-derives-from-remove | write | protocol | complete | 0 | 3 | 353.378 | — | 3 | 3 |
| write-link-satisfies-add | write | argv | complete | 0 | 3 | 364.147 | — | 3 | 3 |
| protocol-write-link-satisfies-add | write | protocol | complete | 0 | 3 | 361.258 | — | 3 | 3 |
| write-link-satisfies-remove | write | argv | complete | 0 | 3 | 358.004 | — | 3 | 3 |
| protocol-write-link-satisfies-remove | write | protocol | complete | 0 | 3 | 353.131 | — | 3 | 3 |
| write-link-spec-trace-add | write | argv | complete | 0 | 3 | 360.872 | — | 3 | 3 |
| protocol-write-link-spec-trace-add | write | protocol | complete | 0 | 3 | 358.439 | — | 3 | 3 |
| write-link-spec-trace-remove | write | argv | complete | 0 | 3 | 352.450 | — | 3 | 3 |
| protocol-write-link-spec-trace-remove | write | protocol | complete | 0 | 3 | 349.264 | — | 3 | 3 |

Slowest completed routes by median
-----------------------------------
1. repair-format-write: 630.468 ms (expected exit 0)
2. protocol-repair-format-write: 629.312 ms (expected exit 0)
3. repair-format-write-targeted: 388.453 ms (expected exit 0)
4. protocol-repair-format-write-targeted: 386.288 ms (expected exit 0)
5. repair-migrate-spec-refs-write: 364.809 ms (expected exit 0)
6. write-link-satisfies-add: 364.147 ms (expected exit 0)
7. write-link-derives-from-add: 363.927 ms (expected exit 0)
8. protocol-write-link-derives-from-add: 363.873 ms (expected exit 0)
9. write-link-blocked-by-add: 362.263 ms (expected exit 0)
10. protocol-write-link-parent-remove: 361.880 ms (expected exit 0)

Each sample records exit status, output byte counts, and SHA-256 hashes. Only unexpected exits include the first 2 KiB of stdout/stderr. Copy/preparation duration is reported separately and is not part of CLI elapsed time.
