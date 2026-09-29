Workflow CLI benchmark: workflow-cli-before-28c6ebe
Status: complete
Fixture: /tmp/workflow-cli-bench.R2NpxP
CLI: /Users/arpit/.codex/worktrees/analysis-path/spec/dist/workflow-cli/workflow-cli.mjs
CLI SHA-256: 9f55948e0636faa2d6b42297a52bbaa2fd77de90f05841acd6928b3c7a5bf268
Legacy CLI: /Users/arpit/.codex/worktrees/analysis-path/spec/dist/cli.js
Legacy CLI SHA-256: 64565ce4fd46783f19020cc86e0837f30b090982baa91479151ad93192d3238b
CLI limitation: package.json declares /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli/workflow-cli.mjs, which is absent; benchmarking the emitted entry /Users/arpit/.codex/worktrees/analysis-path/spec/dist/workflow-cli/workflow-cli.mjs directly.
Revision: 5521752705b3c0a10e229ce7899d115fe3f8ab66
Dataset SHA-256: 35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33
Command: `node /Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/scripts/bench/cli/measure-workflow-cli.mjs --root /tmp/workflow-cli-bench.R2NpxP --output-dir /Users/arpit/Developer/spec/benchmarks/cli --repetitions 3 --warmups 1 --timeout-ms 120000 --label workflow-cli-before-28c6ebe`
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
| check-root-flag | check | argv | complete | 0 | 3 | 1045.555 | — | 3 | 3 |
| protocol-check-root-flag | check | protocol | complete | 0 | 3 | 1042.706 | — | 3 | 3 |
| check-positional-root | check | argv | complete | 0 | 3 | 1039.266 | — | 3 | 3 |
| protocol-check-positional-root | check | protocol | complete | 0 | 3 | 1055.068 | — | 3 | 3 |
| cli-help | control | argv | complete | 0 | 3 | 156.327 | — | 3 | 3 |
| cli-version | control | argv | complete | 0 | 3 | 159.497 | — | 3 | 3 |
| legacy-parse-spec | legacy-file | legacy | complete | 0 | 3 | 160.206 | — | 3 | 3 |
| legacy-check-spec | legacy-file | legacy | complete | 0 | 3 | 155.255 | — | 3 | 3 |
| legacy-format-spec-check | legacy-file | legacy | complete | 1 | 3 | 156.792 | — | 3 | 0 |
| legacy-format-spec-stdout | legacy-file | legacy | complete | 0 | 3 | 154.886 | — | 3 | 3 |
| legacy-format-spec-write | legacy-file | legacy | complete | 0 | 3 | 203.607 | — | 3 | 3 |
| legacy-parse-markdown | legacy-file | legacy | complete | 0 | 3 | 158.889 | — | 3 | 3 |
| legacy-check-markdown | legacy-file | legacy | complete | 0 | 3 | 155.566 | — | 3 | 3 |
| legacy-format-markdown | legacy-file | legacy | complete | 0 | 3 | 156.066 | — | 3 | 3 |
| legacy-format-markdown-check | legacy-file | legacy | complete | 1 | 3 | 156.140 | — | 3 | 0 |
| legacy-format-markdown-write | legacy-file | legacy | complete | 0 | 3 | 165.862 | — | 3 | 3 |
| query-list-task | query | argv | complete | 0 | 3 | 1087.098 | — | 3 | 3 |
| protocol-query-list-task | query | protocol | complete | 0 | 3 | 1085.199 | — | 3 | 3 |
| query-list-task-ready | query | argv | complete | 0 | 3 | 1097.106 | — | 3 | 3 |
| protocol-query-list-task-ready | query | protocol | complete | 0 | 3 | 1076.081 | — | 3 | 3 |
| query-list-task-blocked | query | argv | complete | 0 | 3 | 1091.154 | — | 3 | 3 |
| protocol-query-list-task-blocked | query | protocol | complete | 0 | 3 | 1082.291 | — | 3 | 3 |
| query-list-task-filters | query | argv | complete | 0 | 3 | 1082.101 | — | 3 | 3 |
| protocol-query-list-task-filters | query | protocol | complete | 0 | 3 | 1108.838 | — | 3 | 3 |
| query-list-epic | query | argv | complete | 0 | 3 | 1786.729 | — | 3 | 3 |
| protocol-query-list-epic | query | protocol | complete | 0 | 3 | 1340.530 | — | 3 | 3 |
| query-show-task | query | argv | complete | 0 | 3 | 1191.890 | — | 3 | 3 |
| protocol-query-show-task | query | protocol | complete | 0 | 3 | 1173.955 | — | 3 | 3 |
| query-show-task-tree | query | argv | complete | 0 | 3 | 1153.547 | — | 3 | 3 |
| protocol-query-show-task-tree | query | protocol | complete | 0 | 3 | 1149.566 | — | 3 | 3 |
| query-show-task-why | query | argv | complete | 0 | 3 | 1131.221 | — | 3 | 3 |
| protocol-query-show-task-why | query | protocol | complete | 0 | 3 | 1148.745 | — | 3 | 3 |
| query-show-phase | query | argv | complete | 0 | 3 | 1153.045 | — | 3 | 3 |
| protocol-query-show-phase | query | protocol | complete | 0 | 3 | 1125.039 | — | 3 | 3 |
| query-show-phase-tree | query | argv | complete | 0 | 3 | 1144.080 | — | 3 | 3 |
| protocol-query-show-phase-tree | query | protocol | complete | 0 | 3 | 1130.680 | — | 3 | 3 |
| query-show-epic | query | argv | complete | 0 | 3 | 1123.134 | — | 3 | 3 |
| protocol-query-show-epic | query | protocol | complete | 0 | 3 | 1100.523 | — | 3 | 3 |
| query-show-epic-tree | query | argv | complete | 0 | 3 | 1117.144 | — | 3 | 3 |
| protocol-query-show-epic-tree | query | protocol | complete | 0 | 3 | 1107.295 | — | 3 | 3 |
| query-next | query | argv | complete | 0 | 3 | 1111.793 | — | 3 | 3 |
| protocol-query-next | query | protocol | complete | 0 | 3 | 1115.025 | — | 3 | 3 |
| query-next-epic | query | argv | complete | 0 | 3 | 1111.900 | — | 3 | 3 |
| protocol-query-next-epic | query | protocol | complete | 0 | 3 | 1108.976 | — | 3 | 3 |
| repair-format-check | repair | argv | complete | 1 | 3 | 1114.030 | — | 3 | 0 |
| protocol-repair-format-check | repair | protocol | complete | 1 | 3 | 1087.331 | — | 3 | 0 |
| repair-format-check-targeted | repair | argv | complete | 1 | 3 | 1082.125 | — | 3 | 0 |
| protocol-repair-format-check-targeted | repair | protocol | complete | 1 | 3 | 1090.371 | — | 3 | 0 |
| repair-format-write | repair | argv | complete | 0 | 3 | 3111.570 | — | 3 | 3 |
| protocol-repair-format-write | repair | protocol | complete | 0 | 3 | 3085.423 | — | 3 | 3 |
| repair-format-write-targeted | repair | argv | complete | 0 | 3 | 2856.058 | — | 3 | 3 |
| protocol-repair-format-write-targeted | repair | protocol | complete | 0 | 3 | 2915.040 | — | 3 | 3 |
| repair-index-dry-run | repair | argv | complete | 0 | 3 | 1130.419 | — | 3 | 3 |
| protocol-repair-index-dry-run | repair | protocol | complete | 0 | 3 | 1137.732 | — | 3 | 3 |
| repair-cleanup-dry-run | repair | argv | complete | 0 | 3 | 1180.591 | — | 3 | 3 |
| protocol-repair-cleanup-dry-run | repair | protocol | complete | 0 | 3 | 1150.631 | — | 3 | 3 |
| repair-migrate-spec-refs-dry-run | repair | argv | complete | 0 | 3 | 2032.092 | — | 3 | 3 |
| protocol-repair-migrate-spec-refs-dry-run | repair | protocol | complete | 0 | 3 | 1981.682 | — | 3 | 3 |
| repair-index-write | repair | argv | complete | 0 | 3 | 1122.012 | — | 3 | 3 |
| protocol-repair-index-write | repair | protocol | complete | 0 | 3 | 1117.768 | — | 3 | 3 |
| repair-cleanup-write | repair | argv | complete | 0 | 3 | 1147.665 | — | 3 | 3 |
| protocol-repair-cleanup-write | repair | protocol | complete | 0 | 3 | 1145.742 | — | 3 | 3 |
| repair-migrate-spec-refs-write | repair | argv | complete | 0 | 3 | 1973.636 | — | 3 | 3 |
| protocol-repair-migrate-spec-refs-write | repair | protocol | complete | 0 | 3 | 1978.366 | — | 3 | 3 |
| data-export-stdout | data | argv | complete | 0 | 3 | 1112.717 | — | 3 | 3 |
| protocol-data-export-stdout | data | protocol | complete | 0 | 3 | 1091.625 | — | 3 | 3 |
| data-export-file | data | argv | complete | 0 | 3 | 1132.974 | — | 3 | 3 |
| data-import-dry-run | data | argv | complete | 0 | 3 | 2030.205 | — | 3 | 3 |
| protocol-data-import-dry-run | data | protocol | complete | 0 | 3 | 1992.667 | — | 3 | 3 |
| data-import-write | data | argv | complete | 0 | 3 | 2010.127 | — | 3 | 3 |
| protocol-data-import-write | data | protocol | complete | 0 | 3 | 2009.177 | — | 3 | 3 |
| write-create-plan | write | argv | complete | 0 | 3 | 1133.299 | — | 3 | 3 |
| protocol-write-create-plan | write | protocol | complete | 0 | 3 | 1129.343 | — | 3 | 3 |
| write-create-epic | write | argv | complete | 0 | 3 | 1127.516 | — | 3 | 3 |
| protocol-write-create-epic | write | protocol | complete | 0 | 3 | 1116.642 | — | 3 | 3 |
| write-create-phase | write | argv | complete | 0 | 3 | 1129.493 | — | 3 | 3 |
| protocol-write-create-phase | write | protocol | complete | 0 | 3 | 1113.807 | — | 3 | 3 |
| write-create-task | write | argv | complete | 0 | 3 | 1124.451 | — | 3 | 3 |
| protocol-write-create-task | write | protocol | complete | 0 | 3 | 1132.032 | — | 3 | 3 |
| write-create-spec | write | argv | complete | 0 | 3 | 1136.005 | — | 3 | 3 |
| protocol-write-create-spec | write | protocol | complete | 0 | 3 | 1138.816 | — | 3 | 3 |
| write-edit-plan | write | argv | complete | 0 | 3 | 1436.409 | — | 3 | 3 |
| protocol-write-edit-plan | write | protocol | complete | 0 | 3 | 1436.009 | — | 3 | 3 |
| write-edit-epic | write | argv | complete | 0 | 3 | 1116.018 | — | 3 | 3 |
| protocol-write-edit-epic | write | protocol | complete | 0 | 3 | 1124.926 | — | 3 | 3 |
| write-edit-phase | write | argv | complete | 0 | 3 | 1166.660 | — | 3 | 3 |
| protocol-write-edit-phase | write | protocol | complete | 0 | 3 | 1170.862 | — | 3 | 3 |
| write-edit-task | write | argv | complete | 0 | 3 | 1189.467 | — | 3 | 3 |
| protocol-write-edit-task | write | protocol | complete | 0 | 3 | 1166.445 | — | 3 | 3 |
| write-edit-spec | write | argv | complete | 0 | 3 | 1139.465 | — | 3 | 3 |
| protocol-write-edit-spec | write | protocol | complete | 0 | 3 | 1123.473 | — | 3 | 3 |
| write-link-parent-add | write | argv | complete | 0 | 3 | 2033.149 | — | 3 | 3 |
| protocol-write-link-parent-add | write | protocol | complete | 0 | 3 | 2051.114 | — | 3 | 3 |
| write-link-parent-remove | write | argv | complete | 0 | 3 | 2052.307 | — | 3 | 3 |
| protocol-write-link-parent-remove | write | protocol | complete | 0 | 3 | 2067.082 | — | 3 | 3 |
| write-link-blocked-by-add | write | argv | complete | 0 | 3 | 2054.256 | — | 3 | 3 |
| protocol-write-link-blocked-by-add | write | protocol | complete | 0 | 3 | 2071.918 | — | 3 | 3 |
| write-link-blocked-by-remove | write | argv | complete | 0 | 3 | 2056.420 | — | 3 | 3 |
| protocol-write-link-blocked-by-remove | write | protocol | complete | 0 | 3 | 2079.329 | — | 3 | 3 |
| write-link-derives-from-add | write | argv | complete | 0 | 3 | 2046.757 | — | 3 | 3 |
| protocol-write-link-derives-from-add | write | protocol | complete | 0 | 3 | 2071.505 | — | 3 | 3 |
| write-link-derives-from-remove | write | argv | complete | 0 | 3 | 2070.349 | — | 3 | 3 |
| protocol-write-link-derives-from-remove | write | protocol | complete | 0 | 3 | 2069.204 | — | 3 | 3 |
| write-link-satisfies-add | write | argv | complete | 0 | 3 | 2057.277 | — | 3 | 3 |
| protocol-write-link-satisfies-add | write | protocol | complete | 0 | 3 | 2069.039 | — | 3 | 3 |
| write-link-satisfies-remove | write | argv | complete | 0 | 3 | 2069.999 | — | 3 | 3 |
| protocol-write-link-satisfies-remove | write | protocol | complete | 0 | 3 | 2100.783 | — | 3 | 3 |
| write-link-spec-trace-add | write | argv | complete | 0 | 3 | 2026.805 | — | 3 | 3 |
| protocol-write-link-spec-trace-add | write | protocol | complete | 0 | 3 | 2056.077 | — | 3 | 3 |
| write-link-spec-trace-remove | write | argv | complete | 0 | 3 | 2040.547 | — | 3 | 3 |
| protocol-write-link-spec-trace-remove | write | protocol | complete | 0 | 3 | 2044.774 | — | 3 | 3 |

Slowest completed routes by median
-----------------------------------
1. repair-format-write: 3111.570 ms (expected exit 0)
2. protocol-repair-format-write: 3085.423 ms (expected exit 0)
3. protocol-repair-format-write-targeted: 2915.040 ms (expected exit 0)
4. repair-format-write-targeted: 2856.058 ms (expected exit 0)
5. protocol-write-link-satisfies-remove: 2100.783 ms (expected exit 0)
6. protocol-write-link-blocked-by-remove: 2079.329 ms (expected exit 0)
7. protocol-write-link-blocked-by-add: 2071.918 ms (expected exit 0)
8. protocol-write-link-derives-from-add: 2071.505 ms (expected exit 0)
9. write-link-derives-from-remove: 2070.349 ms (expected exit 0)
10. write-link-satisfies-remove: 2069.999 ms (expected exit 0)

Each sample records exit status, output byte counts, and SHA-256 hashes. Only unexpected exits include the first 2 KiB of stdout/stderr. Copy/preparation duration is reported separately and is not part of CLI elapsed time.
