# Workflow CLI benchmark comparison

- Fixture dataset SHA-256: `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`
- CLI artifact labels before / after: `workflow-cli-before-28c6ebe` / `workflow-cli-after-dff0a03`
- Packed CLI paths before / after: `/Users/arpit/.codex/worktrees/analysis-path/spec/dist/workflow-cli/workflow-cli.mjs` / `/Users/arpit/Developer/spec/dist/workflow-cli/workflow-cli.mjs`
- CLI entry SHA-256 before / after: `9f55948e0636faa2d6b42297a52bbaa2fd77de90f05841acd6928b3c7a5bf268` / `7a03075b8bc00365a964fa0803f648828cd5197c0fbfbb3842ff34a475e8c03d`
- Legacy CLI SHA-256 before / after: `64565ce4fd46783f19020cc86e0837f30b090982baa91479151ad93192d3238b` / `64565ce4fd46783f19020cc86e0837f30b090982baa91479151ad93192d3238b`
- Harness package-bin entry exists: false before, false after (declared path: `/Users/arpit/.codex/worktrees/workflow-cli-benchmarks/spec/dist/workflow-cli/workflow-cli.mjs`); explicit packed entry paths above were used for timing.
- Benchmark harness checkout revision before / after: `5521752705b3c0a10e229ce7899d115fe3f8ab66` / `5521752705b3c0a10e229ce7899d115fe3f8ab66` (this is not the CLI source revision).
- Runtime before / after: `v24.21.0 darwin/arm64` / `v24.21.0 darwin/arm64`
- The run labels and entry hashes identify the packed artifacts; this comparison spans all changes between those artifacts and does not isolate one change.
- Measured repetitions per route: 3; warmups: 1 before and 1 after.
- Medians use all successful measured `elapsedMs` samples; warmups are excluded.
- Delta is after minus before; percent change is delta divided by before. Negative values mean lower elapsed time after the change.
- `speedup_nx` is the unrounded `beforeMedian / afterMedian`; values above 1 are faster after the change.
- Paired output samples: 444; exit-status parity: 444/444; stdout/stderr byte-count parity: 444/444 and 444/444; stdout/stderr SHA-256 parity: 60/444 and 444/444; exact combined hash parity: 60/444 across 15/111 fully hash-matching routes. Per-route parity counts are in the final CSV columns. Successful output payloads were not retained, so hash mismatches cannot be normalized or attributed conclusively; temporary-root path embedding is plausible but unverified.

| route_id | family | invocation | expected_exit_code | before_samples | after_samples | before_median_ms | after_median_ms | delta_ms | change_percent | speedup_nx | paired_samples | exit_status_parity_samples | stdout_bytes_parity_samples | stderr_bytes_parity_samples | stdout_sha256_parity_samples | stderr_sha256_parity_samples | raw_output_hash_parity_samples |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| check-positional-root | check | argv | 0 | 3 | 3 | 1039.266 | 291.908 | -747.358 | -71.91 | 3.5602518601751236 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| check-root-flag | check | argv | 0 | 3 | 3 | 1045.555 | 287.013 | -758.542 | -72.55 | 3.6428837718152143 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| cli-help | control | argv | 0 | 3 | 3 | 156.327 | 161.023 | 4.696 | 3.00 | 0.9708364643560237 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| cli-version | control | argv | 0 | 3 | 3 | 159.497 | 162.399 | 2.902 | 1.82 | 0.9821304318376346 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| data-export-file | data | argv | 0 | 3 | 3 | 1132.974 | 314.290 | -818.684 | -72.26 | 3.604868115434789 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| data-export-stdout | data | argv | 0 | 3 | 3 | 1112.717 | 315.045 | -797.672 | -71.69 | 3.5319303591550413 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| data-import-dry-run | data | argv | 0 | 3 | 3 | 2030.205 | 418.855 | -1611.350 | -79.37 | 4.847035370235522 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| data-import-write | data | argv | 0 | 3 | 3 | 2010.127 | 444.596 | -1565.531 | -77.88 | 4.521244005794024 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-check-markdown | legacy-file | legacy | 0 | 3 | 3 | 155.566 | 161.223 | 5.657 | 3.64 | 0.9649119542497038 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-check-spec | legacy-file | legacy | 0 | 3 | 3 | 155.255 | 161.757 | 6.502 | 4.19 | 0.959803903385943 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-format-markdown | legacy-file | legacy | 0 | 3 | 3 | 156.066 | 163.131 | 7.065 | 4.53 | 0.9566912481379996 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-format-markdown-check | legacy-file | legacy | 1 | 3 | 3 | 156.140 | 162.397 | 6.257 | 4.01 | 0.9614709631335554 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-format-markdown-write | legacy-file | legacy | 0 | 3 | 3 | 165.862 | 167.415 | 1.553 | 0.94 | 0.9907236508078726 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-format-spec-check | legacy-file | legacy | 1 | 3 | 3 | 156.792 | 165.987 | 9.195 | 5.86 | 0.944604095501455 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-format-spec-stdout | legacy-file | legacy | 0 | 3 | 3 | 154.886 | 161.463 | 6.577 | 4.25 | 0.9592662095960065 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-format-spec-write | legacy-file | legacy | 0 | 3 | 3 | 203.607 | 206.248 | 2.641 | 1.30 | 0.9871950273457197 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-parse-markdown | legacy-file | legacy | 0 | 3 | 3 | 158.889 | 159.937 | 1.048 | 0.66 | 0.9934474199215941 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-parse-spec | legacy-file | legacy | 0 | 3 | 3 | 160.206 | 159.017 | -1.189 | -0.74 | 1.0074771879736129 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| protocol-check-positional-root | check | protocol | 0 | 3 | 3 | 1055.068 | 292.797 | -762.271 | -72.25 | 3.603411237136992 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-check-root-flag | check | protocol | 0 | 3 | 3 | 1042.706 | 281.187 | -761.519 | -73.03 | 3.7082297545761356 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-data-export-stdout | data | protocol | 0 | 3 | 3 | 1091.625 | 311.326 | -780.299 | -71.48 | 3.5063727411138164 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-data-import-dry-run | data | protocol | 0 | 3 | 3 | 1992.667 | 420.054 | -1572.613 | -78.92 | 4.743835316411699 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-data-import-write | data | protocol | 0 | 3 | 3 | 2009.177 | 439.396 | -1569.781 | -78.13 | 4.57258828027565 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-epic | query | protocol | 0 | 3 | 3 | 1340.530 | 288.077 | -1052.453 | -78.51 | 4.653373924332731 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task | query | protocol | 0 | 3 | 3 | 1085.199 | 312.858 | -772.341 | -71.17 | 3.468663099553152 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task-blocked | query | protocol | 0 | 3 | 3 | 1082.291 | 307.827 | -774.464 | -71.56 | 3.515906661858771 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task-filters | query | protocol | 0 | 3 | 3 | 1108.838 | 291.207 | -817.631 | -73.74 | 3.807731270196115 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task-ready | query | protocol | 0 | 3 | 3 | 1076.081 | 313.392 | -762.689 | -70.88 | 3.4336581661305967 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-next | query | protocol | 0 | 3 | 3 | 1115.025 | 303.909 | -811.116 | -72.74 | 3.668943664057333 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-next-epic | query | protocol | 0 | 3 | 3 | 1108.976 | 297.442 | -811.534 | -73.18 | 3.728377297086491 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-epic | query | protocol | 0 | 3 | 3 | 1100.523 | 306.303 | -794.220 | -72.17 | 3.5929226941949635 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-epic-tree | query | protocol | 0 | 3 | 3 | 1107.295 | 306.664 | -800.631 | -72.31 | 3.610775963269246 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-phase | query | protocol | 0 | 3 | 3 | 1125.039 | 302.572 | -822.467 | -73.11 | 3.718252184603995 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-phase-tree | query | protocol | 0 | 3 | 3 | 1130.680 | 303.591 | -827.089 | -73.15 | 3.7243528299587276 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-task | query | protocol | 0 | 3 | 3 | 1173.955 | 289.886 | -884.069 | -75.31 | 4.0497126456607075 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-task-tree | query | protocol | 0 | 3 | 3 | 1149.566 | 290.677 | -858.889 | -74.71 | 3.954788304544219 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-task-why | query | protocol | 0 | 3 | 3 | 1148.745 | 299.754 | -848.991 | -73.91 | 3.832292479833463 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-cleanup-dry-run | repair | protocol | 0 | 3 | 3 | 1150.631 | 322.852 | -827.779 | -71.94 | 3.5639580984475865 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-cleanup-write | repair | protocol | 0 | 3 | 3 | 1145.742 | 334.910 | -810.832 | -70.77 | 3.421044459705592 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-check | repair | protocol | 1 | 3 | 3 | 1087.331 | 289.901 | -797.430 | -73.34 | 3.7506976519570467 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-check-targeted | repair | protocol | 1 | 3 | 3 | 1090.371 | 258.056 | -832.315 | -76.33 | 4.225327060793007 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-write | repair | protocol | 0 | 3 | 3 | 3085.423 | 715.518 | -2369.905 | -76.81 | 4.312152873862013 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-write-targeted | repair | protocol | 0 | 3 | 3 | 2915.040 | 448.605 | -2466.435 | -84.61 | 6.498010499214231 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-index-dry-run | repair | protocol | 0 | 3 | 3 | 1137.732 | 305.035 | -832.697 | -73.19 | 3.7298408379366297 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-index-write | repair | protocol | 0 | 3 | 3 | 1117.768 | 328.975 | -788.793 | -70.57 | 3.397729310737898 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-migrate-spec-refs-dry-run | repair | protocol | 0 | 3 | 3 | 1981.682 | 410.856 | -1570.826 | -79.27 | 4.8233006211422005 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-migrate-spec-refs-write | repair | protocol | 0 | 3 | 3 | 1978.366 | 433.253 | -1545.113 | -78.10 | 4.566306522978491 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-create-epic | write | protocol | 0 | 3 | 3 | 1116.642 | 336.862 | -779.780 | -69.83 | 3.314835155048655 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-create-phase | write | protocol | 0 | 3 | 3 | 1113.807 | 333.270 | -780.537 | -70.08 | 3.3420559906382215 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-create-plan | write | protocol | 0 | 3 | 3 | 1129.343 | 339.534 | -789.809 | -69.94 | 3.326155848898785 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-create-spec | write | protocol | 0 | 3 | 3 | 1138.816 | 338.878 | -799.938 | -70.24 | 3.3605486340216837 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-create-task | write | protocol | 0 | 3 | 3 | 1132.032 | 318.325 | -813.707 | -71.88 | 3.5562145605905915 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-epic | write | protocol | 0 | 3 | 3 | 1124.926 | 331.649 | -793.277 | -70.52 | 3.391917358412056 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-phase | write | protocol | 0 | 3 | 3 | 1170.862 | 323.277 | -847.585 | -72.39 | 3.621853704408294 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-plan | write | protocol | 0 | 3 | 3 | 1436.009 | 328.893 | -1107.116 | -77.10 | 4.366189003718535 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-spec | write | protocol | 0 | 3 | 3 | 1123.473 | 331.110 | -792.363 | -70.53 | 3.3930506478209654 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-task | write | protocol | 0 | 3 | 3 | 1166.445 | 325.312 | -841.133 | -72.11 | 3.5856193438914024 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-blocked-by-add | write | protocol | 0 | 3 | 3 | 2071.918 | 457.363 | -1614.555 | -77.93 | 4.530139079899336 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-blocked-by-remove | write | protocol | 0 | 3 | 3 | 2079.329 | 416.186 | -1663.143 | -79.98 | 4.996153162288016 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-derives-from-add | write | protocol | 0 | 3 | 3 | 2071.505 | 424.752 | -1646.753 | -79.50 | 4.876975270275361 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-derives-from-remove | write | protocol | 0 | 3 | 3 | 2069.204 | 411.997 | -1657.207 | -80.09 | 5.0223763765270135 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-parent-add | write | protocol | 0 | 3 | 3 | 2051.114 | 425.714 | -1625.400 | -79.24 | 4.818056253729029 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-parent-remove | write | protocol | 0 | 3 | 3 | 2067.082 | 416.995 | -1650.087 | -79.83 | 4.957090612597273 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-satisfies-add | write | protocol | 0 | 3 | 3 | 2069.039 | 426.487 | -1642.552 | -79.39 | 4.851353030690268 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-satisfies-remove | write | protocol | 0 | 3 | 3 | 2100.783 | 402.832 | -1697.951 | -80.82 | 5.215035051833022 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-spec-trace-add | write | protocol | 0 | 3 | 3 | 2056.077 | 415.424 | -1640.653 | -79.80 | 4.94934572870128 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-spec-trace-remove | write | protocol | 0 | 3 | 3 | 2044.774 | 425.748 | -1619.026 | -79.18 | 4.802780048291478 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-epic | query | argv | 0 | 3 | 3 | 1786.729 | 290.510 | -1496.219 | -83.74 | 6.150318405562632 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task | query | argv | 0 | 3 | 3 | 1087.098 | 301.390 | -785.708 | -72.28 | 3.606947808487342 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task-blocked | query | argv | 0 | 3 | 3 | 1091.154 | 309.332 | -781.822 | -71.65 | 3.5274527045375197 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task-filters | query | argv | 0 | 3 | 3 | 1082.101 | 298.952 | -783.149 | -72.37 | 3.619647970242715 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task-ready | query | argv | 0 | 3 | 3 | 1097.106 | 316.824 | -780.282 | -71.12 | 3.4628247860010606 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-next | query | argv | 0 | 3 | 3 | 1111.793 | 306.030 | -805.763 | -72.47 | 3.6329542855275627 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-next-epic | query | argv | 0 | 3 | 3 | 1111.900 | 300.365 | -811.535 | -72.99 | 3.7018294408469696 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-epic | query | argv | 0 | 3 | 3 | 1123.134 | 306.218 | -816.916 | -72.74 | 3.667759569979557 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-epic-tree | query | argv | 0 | 3 | 3 | 1117.144 | 315.580 | -801.564 | -71.75 | 3.5399708473287284 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-phase | query | argv | 0 | 3 | 3 | 1153.045 | 305.742 | -847.303 | -73.48 | 3.771300639100941 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-phase-tree | query | argv | 0 | 3 | 3 | 1144.080 | 302.589 | -841.491 | -73.55 | 3.780970226941495 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-task | query | argv | 0 | 3 | 3 | 1191.890 | 300.643 | -891.247 | -74.78 | 3.9644694870660557 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-task-tree | query | argv | 0 | 3 | 3 | 1153.547 | 295.302 | -858.245 | -74.40 | 3.9063297911968085 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-task-why | query | argv | 0 | 3 | 3 | 1131.221 | 300.289 | -830.932 | -73.45 | 3.7671076862622344 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-cleanup-dry-run | repair | argv | 0 | 3 | 3 | 1180.591 | 318.542 | -862.049 | -73.02 | 3.706233400933001 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-cleanup-write | repair | argv | 0 | 3 | 3 | 1147.665 | 332.009 | -815.656 | -71.07 | 3.4567285826589034 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-format-check | repair | argv | 1 | 3 | 3 | 1114.030 | 287.043 | -826.987 | -74.23 | 3.8810561483819495 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-format-check-targeted | repair | argv | 1 | 3 | 3 | 1082.125 | 261.593 | -820.532 | -75.83 | 4.1366741464794545 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-format-write | repair | argv | 0 | 3 | 3 | 3111.570 | 724.405 | -2387.165 | -76.72 | 4.295345835547795 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-format-write-targeted | repair | argv | 0 | 3 | 3 | 2856.058 | 456.614 | -2399.444 | -84.01 | 6.254862969597954 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-index-dry-run | repair | argv | 0 | 3 | 3 | 1130.419 | 305.532 | -824.887 | -72.97 | 3.6998383148082694 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-index-write | repair | argv | 0 | 3 | 3 | 1122.012 | 332.509 | -789.503 | -70.36 | 3.3743808438267835 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-migrate-spec-refs-dry-run | repair | argv | 0 | 3 | 3 | 2032.092 | 413.256 | -1618.836 | -79.66 | 4.917271618560893 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-migrate-spec-refs-write | repair | argv | 0 | 3 | 3 | 1973.636 | 412.354 | -1561.282 | -79.11 | 4.786266169359337 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-create-epic | write | argv | 0 | 3 | 3 | 1127.516 | 337.178 | -790.338 | -70.10 | 3.343978551388288 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-create-phase | write | argv | 0 | 3 | 3 | 1129.493 | 333.392 | -796.101 | -70.48 | 3.3878827326390555 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-create-plan | write | argv | 0 | 3 | 3 | 1133.299 | 354.157 | -779.142 | -68.75 | 3.1999903997379695 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-create-spec | write | argv | 0 | 3 | 3 | 1136.005 | 334.877 | -801.128 | -70.52 | 3.3923052344592195 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-create-task | write | argv | 0 | 3 | 3 | 1124.451 | 326.745 | -797.706 | -70.94 | 3.4413717118854152 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-epic | write | argv | 0 | 3 | 3 | 1116.018 | 333.167 | -782.851 | -70.15 | 3.349725513031003 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-phase | write | argv | 0 | 3 | 3 | 1166.660 | 334.865 | -831.795 | -71.30 | 3.4839711525540142 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-plan | write | argv | 0 | 3 | 3 | 1436.409 | 333.474 | -1102.935 | -76.78 | 4.307409273286673 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-spec | write | argv | 0 | 3 | 3 | 1139.465 | 322.418 | -817.047 | -71.70 | 3.5341234050208112 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-task | write | argv | 0 | 3 | 3 | 1189.467 | 336.028 | -853.439 | -71.75 | 3.5397853750282717 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-blocked-by-add | write | argv | 0 | 3 | 3 | 2054.256 | 451.038 | -1603.218 | -78.04 | 4.55450760246365 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-blocked-by-remove | write | argv | 0 | 3 | 3 | 2056.420 | 440.998 | -1615.422 | -78.56 | 4.663105048095456 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-derives-from-add | write | argv | 0 | 3 | 3 | 2046.757 | 420.998 | -1625.759 | -79.43 | 4.861678677808446 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-derives-from-remove | write | argv | 0 | 3 | 3 | 2070.349 | 422.883 | -1647.466 | -79.57 | 4.89579623678417 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-parent-add | write | argv | 0 | 3 | 3 | 2033.149 | 411.420 | -1621.729 | -79.76 | 4.941784551067036 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-parent-remove | write | argv | 0 | 3 | 3 | 2052.307 | 416.834 | -1635.473 | -79.69 | 4.9235594985054 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-satisfies-add | write | argv | 0 | 3 | 3 | 2057.277 | 427.404 | -1629.873 | -79.22 | 4.8134247690709495 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-satisfies-remove | write | argv | 0 | 3 | 3 | 2069.999 | 425.238 | -1644.761 | -79.46 | 4.867859880819681 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-spec-trace-add | write | argv | 0 | 3 | 3 | 2026.805 | 414.675 | -1612.130 | -79.54 | 4.8876951829746185 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-spec-trace-remove | write | argv | 0 | 3 | 3 | 2040.547 | 406.665 | -1633.882 | -80.07 | 5.017759089176595 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
