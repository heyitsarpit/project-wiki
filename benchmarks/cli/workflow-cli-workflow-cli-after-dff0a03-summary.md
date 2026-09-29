Workflow CLI benchmark: workflow-cli-after-dff0a03
Status: complete
Fixture: /tmp/workflow-cli-bench.R2NpxP
CLI: /Users/arpit/Developer/spec/dist/workflow-cli/workflow-cli.mjs
CLI SHA-256: 7a03075b8bc00365a964fa0803f648828cd5197c0fbfbb3842ff34a475e8c03d
Legacy CLI: /Users/arpit/Developer/spec/dist/cli.js
Legacy CLI SHA-256: 64565ce4fd46783f19020cc86e0837f30b090982baa91479151ad93192d3238b
CLI limitation: package.json declares /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli/workflow-cli.mjs, which is absent; benchmarking the emitted entry /Users/arpit/Developer/spec/dist/workflow-cli/workflow-cli.mjs directly.
Revision: 5521752705b3c0a10e229ce7899d115fe3f8ab66
Dataset SHA-256: 35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33
Command: `node /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/scripts/bench/cli/measure-workflow-cli.mjs --root /tmp/workflow-cli-bench.R2NpxP --output-dir /Users/arpit/Developer/spec/benchmarks/cli --repetitions 3 --warmups 1 --timeout-ms 120000 --label workflow-cli-after-dff0a03`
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
| check-root-flag | check | argv | complete | 0 | 3 | 287.013 | — | 3 | 3 |
| protocol-check-root-flag | check | protocol | complete | 0 | 3 | 281.187 | — | 3 | 3 |
| check-positional-root | check | argv | complete | 0 | 3 | 291.908 | — | 3 | 3 |
| protocol-check-positional-root | check | protocol | complete | 0 | 3 | 292.797 | — | 3 | 3 |
| cli-help | control | argv | complete | 0 | 3 | 161.023 | — | 3 | 3 |
| cli-version | control | argv | complete | 0 | 3 | 162.399 | — | 3 | 3 |
| legacy-parse-spec | legacy-file | legacy | complete | 0 | 3 | 159.017 | — | 3 | 3 |
| legacy-check-spec | legacy-file | legacy | complete | 0 | 3 | 161.757 | — | 3 | 3 |
| legacy-format-spec-check | legacy-file | legacy | complete | 1 | 3 | 165.987 | — | 3 | 0 |
| legacy-format-spec-stdout | legacy-file | legacy | complete | 0 | 3 | 161.463 | — | 3 | 3 |
| legacy-format-spec-write | legacy-file | legacy | complete | 0 | 3 | 206.248 | — | 3 | 3 |
| legacy-parse-markdown | legacy-file | legacy | complete | 0 | 3 | 159.937 | — | 3 | 3 |
| legacy-check-markdown | legacy-file | legacy | complete | 0 | 3 | 161.223 | — | 3 | 3 |
| legacy-format-markdown | legacy-file | legacy | complete | 0 | 3 | 163.131 | — | 3 | 3 |
| legacy-format-markdown-check | legacy-file | legacy | complete | 1 | 3 | 162.397 | — | 3 | 0 |
| legacy-format-markdown-write | legacy-file | legacy | complete | 0 | 3 | 167.415 | — | 3 | 3 |
| query-list-task | query | argv | complete | 0 | 3 | 301.390 | — | 3 | 3 |
| protocol-query-list-task | query | protocol | complete | 0 | 3 | 312.858 | — | 3 | 3 |
| query-list-task-ready | query | argv | complete | 0 | 3 | 316.824 | — | 3 | 3 |
| protocol-query-list-task-ready | query | protocol | complete | 0 | 3 | 313.392 | — | 3 | 3 |
| query-list-task-blocked | query | argv | complete | 0 | 3 | 309.332 | — | 3 | 3 |
| protocol-query-list-task-blocked | query | protocol | complete | 0 | 3 | 307.827 | — | 3 | 3 |
| query-list-task-filters | query | argv | complete | 0 | 3 | 298.952 | — | 3 | 3 |
| protocol-query-list-task-filters | query | protocol | complete | 0 | 3 | 291.207 | — | 3 | 3 |
| query-list-epic | query | argv | complete | 0 | 3 | 290.510 | — | 3 | 3 |
| protocol-query-list-epic | query | protocol | complete | 0 | 3 | 288.077 | — | 3 | 3 |
| query-show-task | query | argv | complete | 0 | 3 | 300.643 | — | 3 | 3 |
| protocol-query-show-task | query | protocol | complete | 0 | 3 | 289.886 | — | 3 | 3 |
| query-show-task-tree | query | argv | complete | 0 | 3 | 295.302 | — | 3 | 3 |
| protocol-query-show-task-tree | query | protocol | complete | 0 | 3 | 290.677 | — | 3 | 3 |
| query-show-task-why | query | argv | complete | 0 | 3 | 300.289 | — | 3 | 3 |
| protocol-query-show-task-why | query | protocol | complete | 0 | 3 | 299.754 | — | 3 | 3 |
| query-show-phase | query | argv | complete | 0 | 3 | 305.742 | — | 3 | 3 |
| protocol-query-show-phase | query | protocol | complete | 0 | 3 | 302.572 | — | 3 | 3 |
| query-show-phase-tree | query | argv | complete | 0 | 3 | 302.589 | — | 3 | 3 |
| protocol-query-show-phase-tree | query | protocol | complete | 0 | 3 | 303.591 | — | 3 | 3 |
| query-show-epic | query | argv | complete | 0 | 3 | 306.218 | — | 3 | 3 |
| protocol-query-show-epic | query | protocol | complete | 0 | 3 | 306.303 | — | 3 | 3 |
| query-show-epic-tree | query | argv | complete | 0 | 3 | 315.580 | — | 3 | 3 |
| protocol-query-show-epic-tree | query | protocol | complete | 0 | 3 | 306.664 | — | 3 | 3 |
| query-next | query | argv | complete | 0 | 3 | 306.030 | — | 3 | 3 |
| protocol-query-next | query | protocol | complete | 0 | 3 | 303.909 | — | 3 | 3 |
| query-next-epic | query | argv | complete | 0 | 3 | 300.365 | — | 3 | 3 |
| protocol-query-next-epic | query | protocol | complete | 0 | 3 | 297.442 | — | 3 | 3 |
| repair-format-check | repair | argv | complete | 1 | 3 | 287.043 | — | 3 | 0 |
| protocol-repair-format-check | repair | protocol | complete | 1 | 3 | 289.901 | — | 3 | 0 |
| repair-format-check-targeted | repair | argv | complete | 1 | 3 | 261.593 | — | 3 | 0 |
| protocol-repair-format-check-targeted | repair | protocol | complete | 1 | 3 | 258.056 | — | 3 | 0 |
| repair-format-write | repair | argv | complete | 0 | 3 | 724.405 | — | 3 | 3 |
| protocol-repair-format-write | repair | protocol | complete | 0 | 3 | 715.518 | — | 3 | 3 |
| repair-format-write-targeted | repair | argv | complete | 0 | 3 | 456.614 | — | 3 | 3 |
| protocol-repair-format-write-targeted | repair | protocol | complete | 0 | 3 | 448.605 | — | 3 | 3 |
| repair-index-dry-run | repair | argv | complete | 0 | 3 | 305.532 | — | 3 | 3 |
| protocol-repair-index-dry-run | repair | protocol | complete | 0 | 3 | 305.035 | — | 3 | 3 |
| repair-cleanup-dry-run | repair | argv | complete | 0 | 3 | 318.542 | — | 3 | 3 |
| protocol-repair-cleanup-dry-run | repair | protocol | complete | 0 | 3 | 322.852 | — | 3 | 3 |
| repair-migrate-spec-refs-dry-run | repair | argv | complete | 0 | 3 | 413.256 | — | 3 | 3 |
| protocol-repair-migrate-spec-refs-dry-run | repair | protocol | complete | 0 | 3 | 410.856 | — | 3 | 3 |
| repair-index-write | repair | argv | complete | 0 | 3 | 332.509 | — | 3 | 3 |
| protocol-repair-index-write | repair | protocol | complete | 0 | 3 | 328.975 | — | 3 | 3 |
| repair-cleanup-write | repair | argv | complete | 0 | 3 | 332.009 | — | 3 | 3 |
| protocol-repair-cleanup-write | repair | protocol | complete | 0 | 3 | 334.910 | — | 3 | 3 |
| repair-migrate-spec-refs-write | repair | argv | complete | 0 | 3 | 412.354 | — | 3 | 3 |
| protocol-repair-migrate-spec-refs-write | repair | protocol | complete | 0 | 3 | 433.253 | — | 3 | 3 |
| data-export-stdout | data | argv | complete | 0 | 3 | 315.045 | — | 3 | 3 |
| protocol-data-export-stdout | data | protocol | complete | 0 | 3 | 311.326 | — | 3 | 3 |
| data-export-file | data | argv | complete | 0 | 3 | 314.290 | — | 3 | 3 |
| data-import-dry-run | data | argv | complete | 0 | 3 | 418.855 | — | 3 | 3 |
| protocol-data-import-dry-run | data | protocol | complete | 0 | 3 | 420.054 | — | 3 | 3 |
| data-import-write | data | argv | complete | 0 | 3 | 444.596 | — | 3 | 3 |
| protocol-data-import-write | data | protocol | complete | 0 | 3 | 439.396 | — | 3 | 3 |
| write-create-plan | write | argv | complete | 0 | 3 | 354.157 | — | 3 | 3 |
| protocol-write-create-plan | write | protocol | complete | 0 | 3 | 339.534 | — | 3 | 3 |
| write-create-epic | write | argv | complete | 0 | 3 | 337.178 | — | 3 | 3 |
| protocol-write-create-epic | write | protocol | complete | 0 | 3 | 336.862 | — | 3 | 3 |
| write-create-phase | write | argv | complete | 0 | 3 | 333.392 | — | 3 | 3 |
| protocol-write-create-phase | write | protocol | complete | 0 | 3 | 333.270 | — | 3 | 3 |
| write-create-task | write | argv | complete | 0 | 3 | 326.745 | — | 3 | 3 |
| protocol-write-create-task | write | protocol | complete | 0 | 3 | 318.325 | — | 3 | 3 |
| write-create-spec | write | argv | complete | 0 | 3 | 334.877 | — | 3 | 3 |
| protocol-write-create-spec | write | protocol | complete | 0 | 3 | 338.878 | — | 3 | 3 |
| write-edit-plan | write | argv | complete | 0 | 3 | 333.474 | — | 3 | 3 |
| protocol-write-edit-plan | write | protocol | complete | 0 | 3 | 328.893 | — | 3 | 3 |
| write-edit-epic | write | argv | complete | 0 | 3 | 333.167 | — | 3 | 3 |
| protocol-write-edit-epic | write | protocol | complete | 0 | 3 | 331.649 | — | 3 | 3 |
| write-edit-phase | write | argv | complete | 0 | 3 | 334.865 | — | 3 | 3 |
| protocol-write-edit-phase | write | protocol | complete | 0 | 3 | 323.277 | — | 3 | 3 |
| write-edit-task | write | argv | complete | 0 | 3 | 336.028 | — | 3 | 3 |
| protocol-write-edit-task | write | protocol | complete | 0 | 3 | 325.312 | — | 3 | 3 |
| write-edit-spec | write | argv | complete | 0 | 3 | 322.418 | — | 3 | 3 |
| protocol-write-edit-spec | write | protocol | complete | 0 | 3 | 331.110 | — | 3 | 3 |
| write-link-parent-add | write | argv | complete | 0 | 3 | 411.420 | — | 3 | 3 |
| protocol-write-link-parent-add | write | protocol | complete | 0 | 3 | 425.714 | — | 3 | 3 |
| write-link-parent-remove | write | argv | complete | 0 | 3 | 416.834 | — | 3 | 3 |
| protocol-write-link-parent-remove | write | protocol | complete | 0 | 3 | 416.995 | — | 3 | 3 |
| write-link-blocked-by-add | write | argv | complete | 0 | 3 | 451.038 | — | 3 | 3 |
| protocol-write-link-blocked-by-add | write | protocol | complete | 0 | 3 | 457.363 | — | 3 | 3 |
| write-link-blocked-by-remove | write | argv | complete | 0 | 3 | 440.998 | — | 3 | 3 |
| protocol-write-link-blocked-by-remove | write | protocol | complete | 0 | 3 | 416.186 | — | 3 | 3 |
| write-link-derives-from-add | write | argv | complete | 0 | 3 | 420.998 | — | 3 | 3 |
| protocol-write-link-derives-from-add | write | protocol | complete | 0 | 3 | 424.752 | — | 3 | 3 |
| write-link-derives-from-remove | write | argv | complete | 0 | 3 | 422.883 | — | 3 | 3 |
| protocol-write-link-derives-from-remove | write | protocol | complete | 0 | 3 | 411.997 | — | 3 | 3 |
| write-link-satisfies-add | write | argv | complete | 0 | 3 | 427.404 | — | 3 | 3 |
| protocol-write-link-satisfies-add | write | protocol | complete | 0 | 3 | 426.487 | — | 3 | 3 |
| write-link-satisfies-remove | write | argv | complete | 0 | 3 | 425.238 | — | 3 | 3 |
| protocol-write-link-satisfies-remove | write | protocol | complete | 0 | 3 | 402.832 | — | 3 | 3 |
| write-link-spec-trace-add | write | argv | complete | 0 | 3 | 414.675 | — | 3 | 3 |
| protocol-write-link-spec-trace-add | write | protocol | complete | 0 | 3 | 415.424 | — | 3 | 3 |
| write-link-spec-trace-remove | write | argv | complete | 0 | 3 | 406.665 | — | 3 | 3 |
| protocol-write-link-spec-trace-remove | write | protocol | complete | 0 | 3 | 425.748 | — | 3 | 3 |

Slowest completed routes by median
-----------------------------------
1. repair-format-write: 724.405 ms (expected exit 0)
2. protocol-repair-format-write: 715.518 ms (expected exit 0)
3. protocol-write-link-blocked-by-add: 457.363 ms (expected exit 0)
4. repair-format-write-targeted: 456.614 ms (expected exit 0)
5. write-link-blocked-by-add: 451.038 ms (expected exit 0)
6. protocol-repair-format-write-targeted: 448.605 ms (expected exit 0)
7. data-import-write: 444.596 ms (expected exit 0)
8. write-link-blocked-by-remove: 440.998 ms (expected exit 0)
9. protocol-data-import-write: 439.396 ms (expected exit 0)
10. protocol-repair-migrate-spec-refs-write: 433.253 ms (expected exit 0)

Each sample records exit status, output byte counts, and SHA-256 hashes. Only unexpected exits include the first 2 KiB of stdout/stderr. Copy/preparation duration is reported separately and is not part of CLI elapsed time.
