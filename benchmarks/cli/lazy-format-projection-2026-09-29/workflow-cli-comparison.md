# Workflow CLI benchmark comparison

- Fixture dataset SHA-256: `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`
- CLI artifact labels before / after: `before` / `after-lazy-format-projection-2026-09-29`
- Packed CLI paths before / after: `/Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli.js` / `/Users/arpit/.codex/worktrees/cli-lazy-format/spec/dist/workflow-cli.js`
- CLI entry SHA-256 before / after: `5d9ff6651989748249db2f48b3ff3c42b28e135241824890365e2de135404618` / `5f1cf1daa2abadbd23d9d1f9b732b9c233425bee153275fed5225280c1255079`
- Legacy CLI SHA-256 before / after: `2a704356df51c72100d22364d16501cceb7695719ccb3c241e38dc2c155043dd` / `64565ce4fd46783f19020cc86e0837f30b090982baa91479151ad93192d3238b`
- Harness package-bin entry exists: false before, false after (declared path: `/Users/arpit/.codex/worktrees/cli-lazy-format/spec/dist/workflow-cli/workflow-cli-bootstrap.mjs`); explicit packed entry paths above were used for timing.
- Benchmark harness checkout revision before / after: `bd8df745024502f25d48e62d2776a16d85938164` / `f88d9cf7330bf24e88082e95b720e865d0bd5f21` (this is not the CLI source revision).
- Runtime before / after: `v24.21.0 darwin/arm64` / `v24.21.0 darwin/arm64`
- The run labels and entry hashes identify the packed artifacts; this comparison spans all changes between those artifacts and does not isolate one change.
- Measured repetitions per route: 3; warmups: 1 before and 1 after.
- Medians use all successful measured `elapsedMs` samples; warmups are excluded.
- Delta is after minus before; percent change is delta divided by before. Negative values mean lower elapsed time after the change.
- `speedup_nx` is the unrounded `beforeMedian / afterMedian`; values above 1 are faster after the change.
- Paired output samples: 444; exit-status parity: 444/444; stdout/stderr byte-count parity: 400/444 and 444/444; stdout/stderr SHA-256 parity: 56/444 and 444/444; exact combined hash parity: 56/444 across 14/111 fully hash-matching routes. Per-route parity counts are in the final CSV columns. Successful output payloads were not retained, so hash mismatches cannot be normalized or attributed conclusively; temporary-root path embedding is plausible but unverified.

| route_id | family | invocation | expected_exit_code | before_samples | after_samples | before_median_ms | after_median_ms | delta_ms | change_percent | speedup_nx | paired_samples | exit_status_parity_samples | stdout_bytes_parity_samples | stderr_bytes_parity_samples | stdout_sha256_parity_samples | stderr_sha256_parity_samples | raw_output_hash_parity_samples |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| check-positional-root | check | argv | 0 | 3 | 3 | 275.640 | 267.963 | -7.677 | -2.79 | 1.0286494777264024 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| check-root-flag | check | argv | 0 | 3 | 3 | 279.226 | 270.625 | -8.601 | -3.08 | 1.0317819861431872 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| cli-help | control | argv | 0 | 3 | 3 | 153.325 | 160.656 | 7.331 | 4.78 | 0.954368339806792 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| cli-version | control | argv | 0 | 3 | 3 | 153.948 | 162.464 | 8.516 | 5.53 | 0.9475822336025213 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| data-export-file | data | argv | 0 | 3 | 3 | 295.465 | 290.223 | -5.242 | -1.77 | 1.0180619730345284 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| data-export-stdout | data | argv | 0 | 3 | 3 | 296.531 | 284.823 | -11.708 | -3.95 | 1.041106230887253 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| data-import-dry-run | data | argv | 0 | 3 | 3 | 387.208 | 366.170 | -21.038 | -5.43 | 1.0574541879454897 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| data-import-write | data | argv | 0 | 3 | 3 | 424.612 | 400.858 | -23.754 | -5.59 | 1.0592578918220417 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| legacy-check-markdown | legacy-file | legacy | 0 | 3 | 3 | 147.025 | 152.279 | 5.254 | 3.57 | 0.9654975406983235 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-check-spec | legacy-file | legacy | 0 | 3 | 3 | 148.209 | 151.507 | 3.298 | 2.23 | 0.9782320288831539 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-format-markdown | legacy-file | legacy | 0 | 3 | 3 | 147.292 | 155.791 | 8.499 | 5.77 | 0.9454461425884679 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-format-markdown-check | legacy-file | legacy | 1 | 3 | 3 | 147.233 | 157.875 | 10.642 | 7.23 | 0.9325922406967538 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-format-markdown-write | legacy-file | legacy | 0 | 3 | 3 | 155.276 | 168.672 | 13.396 | 8.63 | 0.9205795864162398 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-format-spec-check | legacy-file | legacy | 1 | 3 | 3 | 148.230 | 155.473 | 7.243 | 4.89 | 0.9534131328269215 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-format-spec-stdout | legacy-file | legacy | 0 | 3 | 3 | 149.166 | 158.296 | 9.130 | 6.12 | 0.9423232425329762 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-format-spec-write | legacy-file | legacy | 0 | 3 | 3 | 187.753 | 196.414 | 8.661 | 4.61 | 0.9559043652692781 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-parse-markdown | legacy-file | legacy | 0 | 3 | 3 | 147.918 | 154.339 | 6.421 | 4.34 | 0.9583967759283137 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-parse-spec | legacy-file | legacy | 0 | 3 | 3 | 160.572 | 152.162 | -8.410 | -5.24 | 1.0552700411403635 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| protocol-check-positional-root | check | protocol | 0 | 3 | 3 | 275.455 | 268.198 | -7.257 | -2.63 | 1.0270583673256326 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-check-root-flag | check | protocol | 0 | 3 | 3 | 275.900 | 267.047 | -8.853 | -3.21 | 1.0331514677191653 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-data-export-stdout | data | protocol | 0 | 3 | 3 | 294.160 | 283.656 | -10.504 | -3.57 | 1.0370307696646643 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-data-import-dry-run | data | protocol | 0 | 3 | 3 | 382.028 | 370.226 | -11.802 | -3.09 | 1.0318778259765657 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| protocol-data-import-write | data | protocol | 0 | 3 | 3 | 424.408 | 406.974 | -17.434 | -4.11 | 1.0428381174227346 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| protocol-query-list-epic | query | protocol | 0 | 3 | 3 | 278.787 | 275.752 | -3.035 | -1.09 | 1.0110062665003334 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task | query | protocol | 0 | 3 | 3 | 301.072 | 281.309 | -19.763 | -6.56 | 1.0702537067779558 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task-blocked | query | protocol | 0 | 3 | 3 | 297.647 | 281.032 | -16.615 | -5.58 | 1.0591213811950242 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task-filters | query | protocol | 0 | 3 | 3 | 289.028 | 269.827 | -19.201 | -6.64 | 1.0711604101887506 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task-ready | query | protocol | 0 | 3 | 3 | 305.652 | 284.735 | -20.917 | -6.84 | 1.0734612885665618 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-next | query | protocol | 0 | 3 | 3 | 287.920 | 280.931 | -6.989 | -2.43 | 1.0248779949524973 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-next-epic | query | protocol | 0 | 3 | 3 | 296.486 | 275.790 | -20.696 | -6.98 | 1.0750426048805248 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-epic | query | protocol | 0 | 3 | 3 | 284.089 | 272.862 | -11.227 | -3.95 | 1.0411453408682776 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-epic-tree | query | protocol | 0 | 3 | 3 | 285.836 | 277.515 | -8.321 | -2.91 | 1.02998396483073 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-phase | query | protocol | 0 | 3 | 3 | 281.120 | 271.468 | -9.652 | -3.43 | 1.0355548351923616 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-phase-tree | query | protocol | 0 | 3 | 3 | 281.684 | 279.384 | -2.300 | -0.82 | 1.0082323969876585 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-task | query | protocol | 0 | 3 | 3 | 280.435 | 268.319 | -12.116 | -4.32 | 1.0451552070483268 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-task-tree | query | protocol | 0 | 3 | 3 | 280.198 | 271.037 | -9.161 | -3.27 | 1.033799813309622 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-task-why | query | protocol | 0 | 3 | 3 | 284.323 | 276.223 | -8.100 | -2.85 | 1.029324133037437 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-cleanup-dry-run | repair | protocol | 0 | 3 | 3 | 356.036 | 296.338 | -59.698 | -16.77 | 1.2014523955753227 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-cleanup-write | repair | protocol | 0 | 3 | 3 | 368.708 | 313.315 | -55.393 | -15.02 | 1.1767965146896895 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-check | repair | protocol | 1 | 3 | 3 | 249.733 | 293.485 | 43.752 | 17.52 | 0.850922534371433 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-check-targeted | repair | protocol | 1 | 3 | 3 | 251.328 | 263.955 | 12.627 | 5.02 | 0.9521623003921124 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-write | repair | protocol | 0 | 3 | 3 | 697.691 | 695.550 | -2.141 | -0.31 | 1.003078139601754 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-write-targeted | repair | protocol | 0 | 3 | 3 | 441.704 | 447.573 | 5.869 | 1.33 | 0.9868870552960076 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-index-dry-run | repair | protocol | 0 | 3 | 3 | 294.970 | 285.418 | -9.552 | -3.24 | 1.033466704973057 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-index-write | repair | protocol | 0 | 3 | 3 | 318.113 | 298.773 | -19.340 | -6.08 | 1.0647314181669696 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-migrate-spec-refs-dry-run | repair | protocol | 0 | 3 | 3 | 396.204 | 373.077 | -23.127 | -5.84 | 1.061989884125797 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-migrate-spec-refs-write | repair | protocol | 0 | 3 | 3 | 399.552 | 388.490 | -11.062 | -2.77 | 1.028474349404103 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-create-epic | write | protocol | 0 | 3 | 3 | 368.532 | 319.835 | -48.697 | -13.21 | 1.152256632326043 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| protocol-write-create-phase | write | protocol | 0 | 3 | 3 | 368.319 | 309.954 | -58.365 | -15.85 | 1.1883021351555392 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-create-plan | write | protocol | 0 | 3 | 3 | 378.615 | 321.996 | -56.619 | -14.95 | 1.1758375880445722 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| protocol-write-create-spec | write | protocol | 0 | 3 | 3 | 376.312 | 326.481 | -49.831 | -13.24 | 1.1526306278160139 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| protocol-write-create-task | write | protocol | 0 | 3 | 3 | 370.054 | 316.934 | -53.120 | -14.35 | 1.1676058737781365 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-epic | write | protocol | 0 | 3 | 3 | 342.752 | 331.515 | -11.237 | -3.28 | 1.0338959021462075 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-phase | write | protocol | 0 | 3 | 3 | 347.667 | 326.080 | -21.587 | -6.21 | 1.0662015456329734 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-plan | write | protocol | 0 | 3 | 3 | 349.607 | 338.512 | -11.095 | -3.17 | 1.0327757952450727 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-spec | write | protocol | 0 | 3 | 3 | 340.618 | 311.335 | -29.283 | -8.60 | 1.0940562416689419 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-task | write | protocol | 0 | 3 | 3 | 347.122 | 313.804 | -33.318 | -9.60 | 1.106174554817657 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-blocked-by-add | write | protocol | 0 | 3 | 3 | 439.852 | 403.029 | -36.823 | -8.37 | 1.0913656337385151 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-blocked-by-remove | write | protocol | 0 | 3 | 3 | 429.684 | 390.732 | -38.952 | -9.07 | 1.0996898129664323 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-derives-from-add | write | protocol | 0 | 3 | 3 | 441.127 | 397.388 | -43.739 | -9.92 | 1.1100662324982133 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-derives-from-remove | write | protocol | 0 | 3 | 3 | 429.603 | 380.398 | -49.205 | -11.45 | 1.129351363571838 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-parent-add | write | protocol | 0 | 3 | 3 | 428.483 | 398.965 | -29.518 | -6.89 | 1.0739864399132757 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-parent-remove | write | protocol | 0 | 3 | 3 | 438.038 | 389.211 | -48.827 | -11.15 | 1.1254512333926843 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-satisfies-add | write | protocol | 0 | 3 | 3 | 439.334 | 390.970 | -48.364 | -11.01 | 1.123702585876154 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-satisfies-remove | write | protocol | 0 | 3 | 3 | 427.561 | 383.518 | -44.043 | -10.30 | 1.1148394599471212 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-spec-trace-add | write | protocol | 0 | 3 | 3 | 438.123 | 387.098 | -51.025 | -11.65 | 1.131814165921808 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-spec-trace-remove | write | protocol | 0 | 3 | 3 | 428.496 | 374.462 | -54.034 | -12.61 | 1.1442976857464842 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-epic | query | argv | 0 | 3 | 3 | 292.855 | 285.444 | -7.411 | -2.53 | 1.0259630610557589 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task | query | argv | 0 | 3 | 3 | 293.602 | 284.700 | -8.902 | -3.03 | 1.0312680014049878 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task-blocked | query | argv | 0 | 3 | 3 | 300.668 | 281.119 | -19.549 | -6.50 | 1.0695399457169383 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task-filters | query | argv | 0 | 3 | 3 | 305.009 | 273.694 | -31.315 | -10.27 | 1.1144160997318173 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task-ready | query | argv | 0 | 3 | 3 | 305.435 | 295.680 | -9.755 | -3.19 | 1.0329917478354977 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-next | query | argv | 0 | 3 | 3 | 288.688 | 278.710 | -9.978 | -3.46 | 1.0358006530085035 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-next-epic | query | argv | 0 | 3 | 3 | 291.739 | 283.057 | -8.682 | -2.98 | 1.030672267423169 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-epic | query | argv | 0 | 3 | 3 | 286.467 | 282.588 | -3.879 | -1.35 | 1.0137266975243109 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-epic-tree | query | argv | 0 | 3 | 3 | 287.909 | 284.581 | -3.328 | -1.16 | 1.011694385781201 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-phase | query | argv | 0 | 3 | 3 | 284.017 | 278.004 | -6.013 | -2.12 | 1.02162918519158 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-phase-tree | query | argv | 0 | 3 | 3 | 285.498 | 277.457 | -8.041 | -2.82 | 1.0289810673365603 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-task | query | argv | 0 | 3 | 3 | 280.448 | 274.085 | -6.363 | -2.27 | 1.0232154258715362 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-task-tree | query | argv | 0 | 3 | 3 | 284.059 | 280.941 | -3.118 | -1.10 | 1.0110984156815845 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-task-why | query | argv | 0 | 3 | 3 | 284.448 | 276.093 | -8.355 | -2.94 | 1.0302615423063965 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-cleanup-dry-run | repair | argv | 0 | 3 | 3 | 356.633 | 302.417 | -54.216 | -15.20 | 1.1792756359596188 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-cleanup-write | repair | argv | 0 | 3 | 3 | 380.398 | 322.201 | -58.197 | -15.30 | 1.1806232755329749 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-format-check | repair | argv | 1 | 3 | 3 | 254.957 | 292.569 | 37.612 | 14.75 | 0.8714422922455899 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-format-check-targeted | repair | argv | 1 | 3 | 3 | 251.429 | 266.011 | 14.582 | 5.80 | 0.9451827180079019 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-format-write | repair | argv | 0 | 3 | 3 | 698.399 | 688.533 | -9.866 | -1.41 | 1.0143290154575018 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-format-write-targeted | repair | argv | 0 | 3 | 3 | 445.239 | 444.702 | -0.537 | -0.12 | 1.0012075502246447 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-index-dry-run | repair | argv | 0 | 3 | 3 | 294.876 | 287.967 | -6.909 | -2.34 | 1.0239923324547604 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-index-write | repair | argv | 0 | 3 | 3 | 322.260 | 305.767 | -16.493 | -5.12 | 1.0539397645919932 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-migrate-spec-refs-dry-run | repair | argv | 0 | 3 | 3 | 390.391 | 368.197 | -22.194 | -5.69 | 1.060277514482736 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-migrate-spec-refs-write | repair | argv | 0 | 3 | 3 | 403.935 | 382.665 | -21.270 | -5.27 | 1.0555838657833876 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-create-epic | write | argv | 0 | 3 | 3 | 376.132 | 325.000 | -51.132 | -13.59 | 1.1573292307692309 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| write-create-phase | write | argv | 0 | 3 | 3 | 371.223 | 314.015 | -57.208 | -15.41 | 1.18218237982262 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-create-plan | write | argv | 0 | 3 | 3 | 384.165 | 331.690 | -52.475 | -13.66 | 1.1582049504054992 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| write-create-spec | write | argv | 0 | 3 | 3 | 375.905 | 324.502 | -51.403 | -13.67 | 1.1584058033540625 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| write-create-task | write | argv | 0 | 3 | 3 | 364.495 | 316.661 | -47.834 | -13.12 | 1.1510574399752416 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-epic | write | argv | 0 | 3 | 3 | 342.760 | 317.328 | -25.432 | -7.42 | 1.0801442041042708 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-phase | write | argv | 0 | 3 | 3 | 347.463 | 319.119 | -28.344 | -8.16 | 1.0888195312720332 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-plan | write | argv | 0 | 3 | 3 | 352.378 | 329.769 | -22.609 | -6.42 | 1.068560113291425 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-spec | write | argv | 0 | 3 | 3 | 342.810 | 322.335 | -20.475 | -5.97 | 1.0635208711433757 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-task | write | argv | 0 | 3 | 3 | 347.567 | 317.374 | -30.193 | -8.69 | 1.0951338168848108 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-blocked-by-add | write | argv | 0 | 3 | 3 | 437.322 | 393.198 | -44.124 | -10.09 | 1.112218271710436 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-blocked-by-remove | write | argv | 0 | 3 | 3 | 430.455 | 392.900 | -37.555 | -8.72 | 1.0955841180962078 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-derives-from-add | write | argv | 0 | 3 | 3 | 440.193 | 403.497 | -36.696 | -8.34 | 1.0909449140885805 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-derives-from-remove | write | argv | 0 | 3 | 3 | 431.227 | 384.950 | -46.277 | -10.73 | 1.120215612417197 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-parent-add | write | argv | 0 | 3 | 3 | 433.360 | 392.528 | -40.832 | -9.42 | 1.104023152488485 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-parent-remove | write | argv | 0 | 3 | 3 | 439.055 | 394.465 | -44.590 | -10.16 | 1.1130391796483845 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-satisfies-add | write | argv | 0 | 3 | 3 | 446.032 | 395.566 | -50.466 | -11.31 | 1.1275792156049813 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-satisfies-remove | write | argv | 0 | 3 | 3 | 432.057 | 384.751 | -47.306 | -10.95 | 1.1229522470376947 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-spec-trace-add | write | argv | 0 | 3 | 3 | 439.901 | 387.265 | -52.636 | -11.97 | 1.135917265954837 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-spec-trace-remove | write | argv | 0 | 3 | 3 | 431.454 | 375.976 | -55.478 | -12.86 | 1.147557290890908 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
