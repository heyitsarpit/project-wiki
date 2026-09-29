Workflow CLI benchmark: after-lazy-format-projection-2026-09-29
Status: complete
Fixture: /tmp/workflow-cli-bench.R2NpxP
CLI: /Users/arpit/.codex/worktrees/cli-lazy-format/spec/dist/workflow-cli.js
CLI SHA-256: 5f1cf1daa2abadbd23d9d1f9b732b9c233425bee153275fed5225280c1255079
Legacy CLI: /Users/arpit/.codex/worktrees/cli-lazy-format/spec/dist/cli.js
Legacy CLI SHA-256: 64565ce4fd46783f19020cc86e0837f30b090982baa91479151ad93192d3238b
CLI limitation: package.json declares /Users/arpit/.codex/worktrees/cli-lazy-format/spec/dist/workflow-cli/workflow-cli-bootstrap.mjs, which is absent; benchmarking the emitted entry /Users/arpit/.codex/worktrees/cli-lazy-format/spec/dist/workflow-cli.js directly.
Revision: f88d9cf7330bf24e88082e95b720e865d0bd5f21
Dataset SHA-256: 35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33
Command: `node /Users/arpit/.codex/worktrees/cli-lazy-format/spec/scripts/bench/cli/measure-workflow-cli.mjs --root /tmp/workflow-cli-bench.R2NpxP --output-dir /Users/arpit/.codex/worktrees/cli-lazy-format/spec/benchmarks/cli/lazy-format-projection-2026-09-29 --repetitions 3 --warmups 1 --timeout-ms 120000 --label after-lazy-format-projection-2026-09-29`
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
| check-root-flag | check | argv | complete | 0 | 3 | 270.625 | — | 3 | 3 |
| protocol-check-root-flag | check | protocol | complete | 0 | 3 | 267.047 | — | 3 | 3 |
| check-positional-root | check | argv | complete | 0 | 3 | 267.963 | — | 3 | 3 |
| protocol-check-positional-root | check | protocol | complete | 0 | 3 | 268.198 | — | 3 | 3 |
| cli-help | control | argv | complete | 0 | 3 | 160.656 | — | 3 | 3 |
| cli-version | control | argv | complete | 0 | 3 | 162.464 | — | 3 | 3 |
| legacy-parse-spec | legacy-file | legacy | complete | 0 | 3 | 152.162 | — | 3 | 3 |
| legacy-check-spec | legacy-file | legacy | complete | 0 | 3 | 151.507 | — | 3 | 3 |
| legacy-format-spec-check | legacy-file | legacy | complete | 1 | 3 | 155.473 | — | 3 | 0 |
| legacy-format-spec-stdout | legacy-file | legacy | complete | 0 | 3 | 158.296 | — | 3 | 3 |
| legacy-format-spec-write | legacy-file | legacy | complete | 0 | 3 | 196.414 | — | 3 | 3 |
| legacy-parse-markdown | legacy-file | legacy | complete | 0 | 3 | 154.339 | — | 3 | 3 |
| legacy-check-markdown | legacy-file | legacy | complete | 0 | 3 | 152.279 | — | 3 | 3 |
| legacy-format-markdown | legacy-file | legacy | complete | 0 | 3 | 155.791 | — | 3 | 3 |
| legacy-format-markdown-check | legacy-file | legacy | complete | 1 | 3 | 157.875 | — | 3 | 0 |
| legacy-format-markdown-write | legacy-file | legacy | complete | 0 | 3 | 168.672 | — | 3 | 3 |
| query-list-task | query | argv | complete | 0 | 3 | 284.700 | — | 3 | 3 |
| protocol-query-list-task | query | protocol | complete | 0 | 3 | 281.309 | — | 3 | 3 |
| query-list-task-ready | query | argv | complete | 0 | 3 | 295.680 | — | 3 | 3 |
| protocol-query-list-task-ready | query | protocol | complete | 0 | 3 | 284.735 | — | 3 | 3 |
| query-list-task-blocked | query | argv | complete | 0 | 3 | 281.119 | — | 3 | 3 |
| protocol-query-list-task-blocked | query | protocol | complete | 0 | 3 | 281.032 | — | 3 | 3 |
| query-list-task-filters | query | argv | complete | 0 | 3 | 273.694 | — | 3 | 3 |
| protocol-query-list-task-filters | query | protocol | complete | 0 | 3 | 269.827 | — | 3 | 3 |
| query-list-epic | query | argv | complete | 0 | 3 | 285.444 | — | 3 | 3 |
| protocol-query-list-epic | query | protocol | complete | 0 | 3 | 275.752 | — | 3 | 3 |
| query-show-task | query | argv | complete | 0 | 3 | 274.085 | — | 3 | 3 |
| protocol-query-show-task | query | protocol | complete | 0 | 3 | 268.319 | — | 3 | 3 |
| query-show-task-tree | query | argv | complete | 0 | 3 | 280.941 | — | 3 | 3 |
| protocol-query-show-task-tree | query | protocol | complete | 0 | 3 | 271.037 | — | 3 | 3 |
| query-show-task-why | query | argv | complete | 0 | 3 | 276.093 | — | 3 | 3 |
| protocol-query-show-task-why | query | protocol | complete | 0 | 3 | 276.223 | — | 3 | 3 |
| query-show-phase | query | argv | complete | 0 | 3 | 278.004 | — | 3 | 3 |
| protocol-query-show-phase | query | protocol | complete | 0 | 3 | 271.468 | — | 3 | 3 |
| query-show-phase-tree | query | argv | complete | 0 | 3 | 277.457 | — | 3 | 3 |
| protocol-query-show-phase-tree | query | protocol | complete | 0 | 3 | 279.384 | — | 3 | 3 |
| query-show-epic | query | argv | complete | 0 | 3 | 282.588 | — | 3 | 3 |
| protocol-query-show-epic | query | protocol | complete | 0 | 3 | 272.862 | — | 3 | 3 |
| query-show-epic-tree | query | argv | complete | 0 | 3 | 284.581 | — | 3 | 3 |
| protocol-query-show-epic-tree | query | protocol | complete | 0 | 3 | 277.515 | — | 3 | 3 |
| query-next | query | argv | complete | 0 | 3 | 278.710 | — | 3 | 3 |
| protocol-query-next | query | protocol | complete | 0 | 3 | 280.931 | — | 3 | 3 |
| query-next-epic | query | argv | complete | 0 | 3 | 283.057 | — | 3 | 3 |
| protocol-query-next-epic | query | protocol | complete | 0 | 3 | 275.790 | — | 3 | 3 |
| repair-format-check | repair | argv | complete | 1 | 3 | 292.569 | — | 3 | 0 |
| protocol-repair-format-check | repair | protocol | complete | 1 | 3 | 293.485 | — | 3 | 0 |
| repair-format-check-targeted | repair | argv | complete | 1 | 3 | 266.011 | — | 3 | 0 |
| protocol-repair-format-check-targeted | repair | protocol | complete | 1 | 3 | 263.955 | — | 3 | 0 |
| repair-format-write | repair | argv | complete | 0 | 3 | 688.533 | — | 3 | 3 |
| protocol-repair-format-write | repair | protocol | complete | 0 | 3 | 695.550 | — | 3 | 3 |
| repair-format-write-targeted | repair | argv | complete | 0 | 3 | 444.702 | — | 3 | 3 |
| protocol-repair-format-write-targeted | repair | protocol | complete | 0 | 3 | 447.573 | — | 3 | 3 |
| repair-index-dry-run | repair | argv | complete | 0 | 3 | 287.967 | — | 3 | 3 |
| protocol-repair-index-dry-run | repair | protocol | complete | 0 | 3 | 285.418 | — | 3 | 3 |
| repair-cleanup-dry-run | repair | argv | complete | 0 | 3 | 302.417 | — | 3 | 3 |
| protocol-repair-cleanup-dry-run | repair | protocol | complete | 0 | 3 | 296.338 | — | 3 | 3 |
| repair-migrate-spec-refs-dry-run | repair | argv | complete | 0 | 3 | 368.197 | — | 3 | 3 |
| protocol-repair-migrate-spec-refs-dry-run | repair | protocol | complete | 0 | 3 | 373.077 | — | 3 | 3 |
| repair-index-write | repair | argv | complete | 0 | 3 | 305.767 | — | 3 | 3 |
| protocol-repair-index-write | repair | protocol | complete | 0 | 3 | 298.773 | — | 3 | 3 |
| repair-cleanup-write | repair | argv | complete | 0 | 3 | 322.201 | — | 3 | 3 |
| protocol-repair-cleanup-write | repair | protocol | complete | 0 | 3 | 313.315 | — | 3 | 3 |
| repair-migrate-spec-refs-write | repair | argv | complete | 0 | 3 | 382.665 | — | 3 | 3 |
| protocol-repair-migrate-spec-refs-write | repair | protocol | complete | 0 | 3 | 388.490 | — | 3 | 3 |
| data-export-stdout | data | argv | complete | 0 | 3 | 284.823 | — | 3 | 3 |
| protocol-data-export-stdout | data | protocol | complete | 0 | 3 | 283.656 | — | 3 | 3 |
| data-export-file | data | argv | complete | 0 | 3 | 290.223 | — | 3 | 3 |
| data-import-dry-run | data | argv | complete | 0 | 3 | 366.170 | — | 3 | 3 |
| protocol-data-import-dry-run | data | protocol | complete | 0 | 3 | 370.226 | — | 3 | 3 |
| data-import-write | data | argv | complete | 0 | 3 | 400.858 | — | 3 | 3 |
| protocol-data-import-write | data | protocol | complete | 0 | 3 | 406.974 | — | 3 | 3 |
| write-create-plan | write | argv | complete | 0 | 3 | 331.690 | — | 3 | 3 |
| protocol-write-create-plan | write | protocol | complete | 0 | 3 | 321.996 | — | 3 | 3 |
| write-create-epic | write | argv | complete | 0 | 3 | 325.000 | — | 3 | 3 |
| protocol-write-create-epic | write | protocol | complete | 0 | 3 | 319.835 | — | 3 | 3 |
| write-create-phase | write | argv | complete | 0 | 3 | 314.015 | — | 3 | 3 |
| protocol-write-create-phase | write | protocol | complete | 0 | 3 | 309.954 | — | 3 | 3 |
| write-create-task | write | argv | complete | 0 | 3 | 316.661 | — | 3 | 3 |
| protocol-write-create-task | write | protocol | complete | 0 | 3 | 316.934 | — | 3 | 3 |
| write-create-spec | write | argv | complete | 0 | 3 | 324.502 | — | 3 | 3 |
| protocol-write-create-spec | write | protocol | complete | 0 | 3 | 326.481 | — | 3 | 3 |
| write-edit-plan | write | argv | complete | 0 | 3 | 329.769 | — | 3 | 3 |
| protocol-write-edit-plan | write | protocol | complete | 0 | 3 | 338.512 | — | 3 | 3 |
| write-edit-epic | write | argv | complete | 0 | 3 | 317.328 | — | 3 | 3 |
| protocol-write-edit-epic | write | protocol | complete | 0 | 3 | 331.515 | — | 3 | 3 |
| write-edit-phase | write | argv | complete | 0 | 3 | 319.119 | — | 3 | 3 |
| protocol-write-edit-phase | write | protocol | complete | 0 | 3 | 326.080 | — | 3 | 3 |
| write-edit-task | write | argv | complete | 0 | 3 | 317.374 | — | 3 | 3 |
| protocol-write-edit-task | write | protocol | complete | 0 | 3 | 313.804 | — | 3 | 3 |
| write-edit-spec | write | argv | complete | 0 | 3 | 322.335 | — | 3 | 3 |
| protocol-write-edit-spec | write | protocol | complete | 0 | 3 | 311.335 | — | 3 | 3 |
| write-link-parent-add | write | argv | complete | 0 | 3 | 392.528 | — | 3 | 3 |
| protocol-write-link-parent-add | write | protocol | complete | 0 | 3 | 398.965 | — | 3 | 3 |
| write-link-parent-remove | write | argv | complete | 0 | 3 | 394.465 | — | 3 | 3 |
| protocol-write-link-parent-remove | write | protocol | complete | 0 | 3 | 389.211 | — | 3 | 3 |
| write-link-blocked-by-add | write | argv | complete | 0 | 3 | 393.198 | — | 3 | 3 |
| protocol-write-link-blocked-by-add | write | protocol | complete | 0 | 3 | 403.029 | — | 3 | 3 |
| write-link-blocked-by-remove | write | argv | complete | 0 | 3 | 392.900 | — | 3 | 3 |
| protocol-write-link-blocked-by-remove | write | protocol | complete | 0 | 3 | 390.732 | — | 3 | 3 |
| write-link-derives-from-add | write | argv | complete | 0 | 3 | 403.497 | — | 3 | 3 |
| protocol-write-link-derives-from-add | write | protocol | complete | 0 | 3 | 397.388 | — | 3 | 3 |
| write-link-derives-from-remove | write | argv | complete | 0 | 3 | 384.950 | — | 3 | 3 |
| protocol-write-link-derives-from-remove | write | protocol | complete | 0 | 3 | 380.398 | — | 3 | 3 |
| write-link-satisfies-add | write | argv | complete | 0 | 3 | 395.566 | — | 3 | 3 |
| protocol-write-link-satisfies-add | write | protocol | complete | 0 | 3 | 390.970 | — | 3 | 3 |
| write-link-satisfies-remove | write | argv | complete | 0 | 3 | 384.751 | — | 3 | 3 |
| protocol-write-link-satisfies-remove | write | protocol | complete | 0 | 3 | 383.518 | — | 3 | 3 |
| write-link-spec-trace-add | write | argv | complete | 0 | 3 | 387.265 | — | 3 | 3 |
| protocol-write-link-spec-trace-add | write | protocol | complete | 0 | 3 | 387.098 | — | 3 | 3 |
| write-link-spec-trace-remove | write | argv | complete | 0 | 3 | 375.976 | — | 3 | 3 |
| protocol-write-link-spec-trace-remove | write | protocol | complete | 0 | 3 | 374.462 | — | 3 | 3 |

Slowest completed routes by median
-----------------------------------
1. protocol-repair-format-write: 695.550 ms (expected exit 0)
2. repair-format-write: 688.533 ms (expected exit 0)
3. protocol-repair-format-write-targeted: 447.573 ms (expected exit 0)
4. repair-format-write-targeted: 444.702 ms (expected exit 0)
5. protocol-data-import-write: 406.974 ms (expected exit 0)
6. write-link-derives-from-add: 403.497 ms (expected exit 0)
7. protocol-write-link-blocked-by-add: 403.029 ms (expected exit 0)
8. data-import-write: 400.858 ms (expected exit 0)
9. protocol-write-link-parent-add: 398.965 ms (expected exit 0)
10. protocol-write-link-derives-from-add: 397.388 ms (expected exit 0)

Each sample records exit status, output byte counts, and SHA-256 hashes. Only unexpected exits include the first 2 KiB of stdout/stderr. Copy/preparation duration is reported separately and is not part of CLI elapsed time.
