Workflow CLI benchmark: before
Status: complete
Fixture: /tmp/workflow-cli-bench.R2NpxP
CLI: /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli.js
CLI SHA-256: 5d9ff6651989748249db2f48b3ff3c42b28e135241824890365e2de135404618
Legacy CLI: /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/cli.js
Legacy CLI SHA-256: 2a704356df51c72100d22364d16501cceb7695719ccb3c241e38dc2c155043dd
CLI limitation: package.json declares /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli/workflow-cli.mjs, which is absent; benchmarking the emitted entry /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli.js directly.
Revision: bd8df745024502f25d48e62d2776a16d85938164
Dataset SHA-256: 35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33
Command: `node /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/scripts/bench/cli/measure-workflow-cli.mjs --root /tmp/workflow-cli-bench.R2NpxP --output-dir /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/benchmarks/cli --repetitions 3 --warmups 1 --timeout-ms 120000 --label before`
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
| check-root-flag | check | argv | complete | 0 | 3 | 279.226 | — | 3 | 3 |
| protocol-check-root-flag | check | protocol | complete | 0 | 3 | 275.900 | — | 3 | 3 |
| check-positional-root | check | argv | complete | 0 | 3 | 275.640 | — | 3 | 3 |
| protocol-check-positional-root | check | protocol | complete | 0 | 3 | 275.455 | — | 3 | 3 |
| cli-help | control | argv | complete | 0 | 3 | 153.325 | — | 3 | 3 |
| cli-version | control | argv | complete | 0 | 3 | 153.948 | — | 3 | 3 |
| legacy-parse-spec | legacy-file | legacy | complete | 0 | 3 | 160.572 | — | 3 | 3 |
| legacy-check-spec | legacy-file | legacy | complete | 0 | 3 | 148.209 | — | 3 | 3 |
| legacy-format-spec-check | legacy-file | legacy | complete | 1 | 3 | 148.230 | — | 3 | 0 |
| legacy-format-spec-stdout | legacy-file | legacy | complete | 0 | 3 | 149.166 | — | 3 | 3 |
| legacy-format-spec-write | legacy-file | legacy | complete | 0 | 3 | 187.753 | — | 3 | 3 |
| legacy-parse-markdown | legacy-file | legacy | complete | 0 | 3 | 147.918 | — | 3 | 3 |
| legacy-check-markdown | legacy-file | legacy | complete | 0 | 3 | 147.025 | — | 3 | 3 |
| legacy-format-markdown | legacy-file | legacy | complete | 0 | 3 | 147.292 | — | 3 | 3 |
| legacy-format-markdown-check | legacy-file | legacy | complete | 1 | 3 | 147.233 | — | 3 | 0 |
| legacy-format-markdown-write | legacy-file | legacy | complete | 0 | 3 | 155.276 | — | 3 | 3 |
| query-list-task | query | argv | complete | 0 | 3 | 293.602 | — | 3 | 3 |
| protocol-query-list-task | query | protocol | complete | 0 | 3 | 301.072 | — | 3 | 3 |
| query-list-task-ready | query | argv | complete | 0 | 3 | 305.435 | — | 3 | 3 |
| protocol-query-list-task-ready | query | protocol | complete | 0 | 3 | 305.652 | — | 3 | 3 |
| query-list-task-blocked | query | argv | complete | 0 | 3 | 300.668 | — | 3 | 3 |
| protocol-query-list-task-blocked | query | protocol | complete | 0 | 3 | 297.647 | — | 3 | 3 |
| query-list-task-filters | query | argv | complete | 0 | 3 | 305.009 | — | 3 | 3 |
| protocol-query-list-task-filters | query | protocol | complete | 0 | 3 | 289.028 | — | 3 | 3 |
| query-list-epic | query | argv | complete | 0 | 3 | 292.855 | — | 3 | 3 |
| protocol-query-list-epic | query | protocol | complete | 0 | 3 | 278.787 | — | 3 | 3 |
| query-show-task | query | argv | complete | 0 | 3 | 280.448 | — | 3 | 3 |
| protocol-query-show-task | query | protocol | complete | 0 | 3 | 280.435 | — | 3 | 3 |
| query-show-task-tree | query | argv | complete | 0 | 3 | 284.059 | — | 3 | 3 |
| protocol-query-show-task-tree | query | protocol | complete | 0 | 3 | 280.198 | — | 3 | 3 |
| query-show-task-why | query | argv | complete | 0 | 3 | 284.448 | — | 3 | 3 |
| protocol-query-show-task-why | query | protocol | complete | 0 | 3 | 284.323 | — | 3 | 3 |
| query-show-phase | query | argv | complete | 0 | 3 | 284.017 | — | 3 | 3 |
| protocol-query-show-phase | query | protocol | complete | 0 | 3 | 281.120 | — | 3 | 3 |
| query-show-phase-tree | query | argv | complete | 0 | 3 | 285.498 | — | 3 | 3 |
| protocol-query-show-phase-tree | query | protocol | complete | 0 | 3 | 281.684 | — | 3 | 3 |
| query-show-epic | query | argv | complete | 0 | 3 | 286.467 | — | 3 | 3 |
| protocol-query-show-epic | query | protocol | complete | 0 | 3 | 284.089 | — | 3 | 3 |
| query-show-epic-tree | query | argv | complete | 0 | 3 | 287.909 | — | 3 | 3 |
| protocol-query-show-epic-tree | query | protocol | complete | 0 | 3 | 285.836 | — | 3 | 3 |
| query-next | query | argv | complete | 0 | 3 | 288.688 | — | 3 | 3 |
| protocol-query-next | query | protocol | complete | 0 | 3 | 287.920 | — | 3 | 3 |
| query-next-epic | query | argv | complete | 0 | 3 | 291.739 | — | 3 | 3 |
| protocol-query-next-epic | query | protocol | complete | 0 | 3 | 296.486 | — | 3 | 3 |
| repair-format-check | repair | argv | complete | 1 | 3 | 254.957 | — | 3 | 0 |
| protocol-repair-format-check | repair | protocol | complete | 1 | 3 | 249.733 | — | 3 | 0 |
| repair-format-check-targeted | repair | argv | complete | 1 | 3 | 251.429 | — | 3 | 0 |
| protocol-repair-format-check-targeted | repair | protocol | complete | 1 | 3 | 251.328 | — | 3 | 0 |
| repair-format-write | repair | argv | complete | 0 | 3 | 698.399 | — | 3 | 3 |
| protocol-repair-format-write | repair | protocol | complete | 0 | 3 | 697.691 | — | 3 | 3 |
| repair-format-write-targeted | repair | argv | complete | 0 | 3 | 445.239 | — | 3 | 3 |
| protocol-repair-format-write-targeted | repair | protocol | complete | 0 | 3 | 441.704 | — | 3 | 3 |
| repair-index-dry-run | repair | argv | complete | 0 | 3 | 294.876 | — | 3 | 3 |
| protocol-repair-index-dry-run | repair | protocol | complete | 0 | 3 | 294.970 | — | 3 | 3 |
| repair-cleanup-dry-run | repair | argv | complete | 0 | 3 | 356.633 | — | 3 | 3 |
| protocol-repair-cleanup-dry-run | repair | protocol | complete | 0 | 3 | 356.036 | — | 3 | 3 |
| repair-migrate-spec-refs-dry-run | repair | argv | complete | 0 | 3 | 390.391 | — | 3 | 3 |
| protocol-repair-migrate-spec-refs-dry-run | repair | protocol | complete | 0 | 3 | 396.204 | — | 3 | 3 |
| repair-index-write | repair | argv | complete | 0 | 3 | 322.260 | — | 3 | 3 |
| protocol-repair-index-write | repair | protocol | complete | 0 | 3 | 318.113 | — | 3 | 3 |
| repair-cleanup-write | repair | argv | complete | 0 | 3 | 380.398 | — | 3 | 3 |
| protocol-repair-cleanup-write | repair | protocol | complete | 0 | 3 | 368.708 | — | 3 | 3 |
| repair-migrate-spec-refs-write | repair | argv | complete | 0 | 3 | 403.935 | — | 3 | 3 |
| protocol-repair-migrate-spec-refs-write | repair | protocol | complete | 0 | 3 | 399.552 | — | 3 | 3 |
| data-export-stdout | data | argv | complete | 0 | 3 | 296.531 | — | 3 | 3 |
| protocol-data-export-stdout | data | protocol | complete | 0 | 3 | 294.160 | — | 3 | 3 |
| data-export-file | data | argv | complete | 0 | 3 | 295.465 | — | 3 | 3 |
| data-import-dry-run | data | argv | complete | 0 | 3 | 387.208 | — | 3 | 3 |
| protocol-data-import-dry-run | data | protocol | complete | 0 | 3 | 382.028 | — | 3 | 3 |
| data-import-write | data | argv | complete | 0 | 3 | 424.612 | — | 3 | 3 |
| protocol-data-import-write | data | protocol | complete | 0 | 3 | 424.408 | — | 3 | 3 |
| write-create-plan | write | argv | complete | 0 | 3 | 384.165 | — | 3 | 3 |
| protocol-write-create-plan | write | protocol | complete | 0 | 3 | 378.615 | — | 3 | 3 |
| write-create-epic | write | argv | complete | 0 | 3 | 376.132 | — | 3 | 3 |
| protocol-write-create-epic | write | protocol | complete | 0 | 3 | 368.532 | — | 3 | 3 |
| write-create-phase | write | argv | complete | 0 | 3 | 371.223 | — | 3 | 3 |
| protocol-write-create-phase | write | protocol | complete | 0 | 3 | 368.319 | — | 3 | 3 |
| write-create-task | write | argv | complete | 0 | 3 | 364.495 | — | 3 | 3 |
| protocol-write-create-task | write | protocol | complete | 0 | 3 | 370.054 | — | 3 | 3 |
| write-create-spec | write | argv | complete | 0 | 3 | 375.905 | — | 3 | 3 |
| protocol-write-create-spec | write | protocol | complete | 0 | 3 | 376.312 | — | 3 | 3 |
| write-edit-plan | write | argv | complete | 0 | 3 | 352.378 | — | 3 | 3 |
| protocol-write-edit-plan | write | protocol | complete | 0 | 3 | 349.607 | — | 3 | 3 |
| write-edit-epic | write | argv | complete | 0 | 3 | 342.760 | — | 3 | 3 |
| protocol-write-edit-epic | write | protocol | complete | 0 | 3 | 342.752 | — | 3 | 3 |
| write-edit-phase | write | argv | complete | 0 | 3 | 347.463 | — | 3 | 3 |
| protocol-write-edit-phase | write | protocol | complete | 0 | 3 | 347.667 | — | 3 | 3 |
| write-edit-task | write | argv | complete | 0 | 3 | 347.567 | — | 3 | 3 |
| protocol-write-edit-task | write | protocol | complete | 0 | 3 | 347.122 | — | 3 | 3 |
| write-edit-spec | write | argv | complete | 0 | 3 | 342.810 | — | 3 | 3 |
| protocol-write-edit-spec | write | protocol | complete | 0 | 3 | 340.618 | — | 3 | 3 |
| write-link-parent-add | write | argv | complete | 0 | 3 | 433.360 | — | 3 | 3 |
| protocol-write-link-parent-add | write | protocol | complete | 0 | 3 | 428.483 | — | 3 | 3 |
| write-link-parent-remove | write | argv | complete | 0 | 3 | 439.055 | — | 3 | 3 |
| protocol-write-link-parent-remove | write | protocol | complete | 0 | 3 | 438.038 | — | 3 | 3 |
| write-link-blocked-by-add | write | argv | complete | 0 | 3 | 437.322 | — | 3 | 3 |
| protocol-write-link-blocked-by-add | write | protocol | complete | 0 | 3 | 439.852 | — | 3 | 3 |
| write-link-blocked-by-remove | write | argv | complete | 0 | 3 | 430.455 | — | 3 | 3 |
| protocol-write-link-blocked-by-remove | write | protocol | complete | 0 | 3 | 429.684 | — | 3 | 3 |
| write-link-derives-from-add | write | argv | complete | 0 | 3 | 440.193 | — | 3 | 3 |
| protocol-write-link-derives-from-add | write | protocol | complete | 0 | 3 | 441.127 | — | 3 | 3 |
| write-link-derives-from-remove | write | argv | complete | 0 | 3 | 431.227 | — | 3 | 3 |
| protocol-write-link-derives-from-remove | write | protocol | complete | 0 | 3 | 429.603 | — | 3 | 3 |
| write-link-satisfies-add | write | argv | complete | 0 | 3 | 446.032 | — | 3 | 3 |
| protocol-write-link-satisfies-add | write | protocol | complete | 0 | 3 | 439.334 | — | 3 | 3 |
| write-link-satisfies-remove | write | argv | complete | 0 | 3 | 432.057 | — | 3 | 3 |
| protocol-write-link-satisfies-remove | write | protocol | complete | 0 | 3 | 427.561 | — | 3 | 3 |
| write-link-spec-trace-add | write | argv | complete | 0 | 3 | 439.901 | — | 3 | 3 |
| protocol-write-link-spec-trace-add | write | protocol | complete | 0 | 3 | 438.123 | — | 3 | 3 |
| write-link-spec-trace-remove | write | argv | complete | 0 | 3 | 431.454 | — | 3 | 3 |
| protocol-write-link-spec-trace-remove | write | protocol | complete | 0 | 3 | 428.496 | — | 3 | 3 |

Slowest completed routes by median
-----------------------------------
1. repair-format-write: 698.399 ms (expected exit 0)
2. protocol-repair-format-write: 697.691 ms (expected exit 0)
3. write-link-satisfies-add: 446.032 ms (expected exit 0)
4. repair-format-write-targeted: 445.239 ms (expected exit 0)
5. protocol-repair-format-write-targeted: 441.704 ms (expected exit 0)
6. protocol-write-link-derives-from-add: 441.127 ms (expected exit 0)
7. write-link-derives-from-add: 440.193 ms (expected exit 0)
8. write-link-spec-trace-add: 439.901 ms (expected exit 0)
9. protocol-write-link-blocked-by-add: 439.852 ms (expected exit 0)
10. protocol-write-link-satisfies-add: 439.334 ms (expected exit 0)

Each sample records exit status, output byte counts, and SHA-256 hashes. Only unexpected exits include the first 2 KiB of stdout/stderr. Copy/preparation duration is reported separately and is not part of CLI elapsed time.
