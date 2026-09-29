# Workflow CLI benchmark comparison

- Fixture dataset SHA-256: `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`
- CLI artifact labels before / after: `workflow-cli-before-28c6ebe` / `after-lazy-format-projection-2026-09-29`
- Packed CLI paths before / after: `/Users/arpit/.codex/worktrees/analysis-path/spec/dist/workflow-cli/workflow-cli.mjs` / `/Users/arpit/.codex/worktrees/cli-lazy-format/spec/dist/workflow-cli.js`
- CLI entry SHA-256 before / after: `9f55948e0636faa2d6b42297a52bbaa2fd77de90f05841acd6928b3c7a5bf268` / `5f1cf1daa2abadbd23d9d1f9b732b9c233425bee153275fed5225280c1255079`
- Legacy CLI SHA-256 before / after: `64565ce4fd46783f19020cc86e0837f30b090982baa91479151ad93192d3238b` / `64565ce4fd46783f19020cc86e0837f30b090982baa91479151ad93192d3238b`
- Harness package-bin entry exists: false before, false after (declared path: `/Users/arpit/.codex/worktrees/cli-lazy-format/spec/dist/workflow-cli/workflow-cli-bootstrap.mjs`); explicit packed entry paths above were used for timing.
- Benchmark harness checkout revision before / after: `5521752705b3c0a10e229ce7899d115fe3f8ab66` / `f88d9cf7330bf24e88082e95b720e865d0bd5f21` (this is not the CLI source revision).
- Runtime before / after: `v24.21.0 darwin/arm64` / `v24.21.0 darwin/arm64`
- The run labels and entry hashes identify the packed artifacts; this comparison spans all changes between those artifacts and does not isolate one change.
- Measured repetitions per route: 3; warmups: 1 before and 1 after.
- Medians use all successful measured `elapsedMs` samples; warmups are excluded.
- Delta is after minus before; percent change is delta divided by before. Negative values mean lower elapsed time after the change.
- `speedup_nx` is the unrounded `beforeMedian / afterMedian`; values above 1 are faster after the change.
- Paired output samples: 444; exit-status parity: 444/444; stdout/stderr byte-count parity: 404/444 and 444/444; stdout/stderr SHA-256 parity: 60/444 and 444/444; exact combined hash parity: 60/444 across 15/111 fully hash-matching routes. Per-route parity counts are in the final CSV columns. Successful output payloads were not retained, so hash mismatches cannot be normalized or attributed conclusively; temporary-root path embedding is plausible but unverified.

| route_id | family | invocation | expected_exit_code | before_samples | after_samples | before_median_ms | after_median_ms | delta_ms | change_percent | speedup_nx | paired_samples | exit_status_parity_samples | stdout_bytes_parity_samples | stderr_bytes_parity_samples | stdout_sha256_parity_samples | stderr_sha256_parity_samples | raw_output_hash_parity_samples |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| check-positional-root | check | argv | 0 | 3 | 3 | 1039.266 | 267.963 | -771.303 | -74.22 | 3.878393658826032 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| check-root-flag | check | argv | 0 | 3 | 3 | 1045.555 | 270.625 | -774.930 | -74.12 | 3.863482678983834 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| cli-help | control | argv | 0 | 3 | 3 | 156.327 | 160.656 | 4.329 | 2.77 | 0.973054227666567 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| cli-version | control | argv | 0 | 3 | 3 | 159.497 | 162.464 | 2.967 | 1.86 | 0.9817374926137483 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| data-export-file | data | argv | 0 | 3 | 3 | 1132.974 | 290.223 | -842.751 | -74.38 | 3.9038050051167548 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| data-export-stdout | data | argv | 0 | 3 | 3 | 1112.717 | 284.823 | -827.894 | -74.40 | 3.9066964395431554 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| data-import-dry-run | data | argv | 0 | 3 | 3 | 2030.205 | 366.170 | -1664.035 | -81.96 | 5.544432913673976 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| data-import-write | data | argv | 0 | 3 | 3 | 2010.127 | 400.858 | -1609.269 | -80.06 | 5.014561266084249 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| legacy-check-markdown | legacy-file | legacy | 0 | 3 | 3 | 155.566 | 152.279 | -3.287 | -2.11 | 1.0215853794679504 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-check-spec | legacy-file | legacy | 0 | 3 | 3 | 155.255 | 151.507 | -3.748 | -2.41 | 1.024738130911443 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-format-markdown | legacy-file | legacy | 0 | 3 | 3 | 156.066 | 155.791 | -0.275 | -0.18 | 1.0017651854086564 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-format-markdown-check | legacy-file | legacy | 1 | 3 | 3 | 156.140 | 157.875 | 1.735 | 1.11 | 0.9890102929532857 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-format-markdown-write | legacy-file | legacy | 0 | 3 | 3 | 165.862 | 168.672 | 2.810 | 1.69 | 0.983340447732878 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-format-spec-check | legacy-file | legacy | 1 | 3 | 3 | 156.792 | 155.473 | -1.319 | -0.84 | 1.0084837881818707 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-format-spec-stdout | legacy-file | legacy | 0 | 3 | 3 | 154.886 | 158.296 | 3.410 | 2.20 | 0.9784580785364129 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-format-spec-write | legacy-file | legacy | 0 | 3 | 3 | 203.607 | 196.414 | -7.193 | -3.53 | 1.036621625749692 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| legacy-parse-markdown | legacy-file | legacy | 0 | 3 | 3 | 158.889 | 154.339 | -4.550 | -2.86 | 1.0294805590291503 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| legacy-parse-spec | legacy-file | legacy | 0 | 3 | 3 | 160.206 | 152.162 | -8.044 | -5.02 | 1.0528647099801527 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| protocol-check-positional-root | check | protocol | 0 | 3 | 3 | 1055.068 | 268.198 | -786.870 | -74.58 | 3.933914496006682 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-check-root-flag | check | protocol | 0 | 3 | 3 | 1042.706 | 267.047 | -775.659 | -74.39 | 3.9045785947791956 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-data-export-stdout | data | protocol | 0 | 3 | 3 | 1091.625 | 283.656 | -807.969 | -74.02 | 3.84841145612996 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-data-import-dry-run | data | protocol | 0 | 3 | 3 | 1992.667 | 370.226 | -1622.441 | -81.42 | 5.382298920119062 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| protocol-data-import-write | data | protocol | 0 | 3 | 3 | 2009.177 | 406.974 | -1602.203 | -79.74 | 4.9368682028827395 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| protocol-query-list-epic | query | protocol | 0 | 3 | 3 | 1340.530 | 275.752 | -1064.778 | -79.43 | 4.861360933012271 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task | query | protocol | 0 | 3 | 3 | 1085.199 | 281.309 | -803.890 | -74.08 | 3.8576760786181743 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task-blocked | query | protocol | 0 | 3 | 3 | 1082.291 | 281.032 | -801.259 | -74.03 | 3.8511308320760627 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task-filters | query | protocol | 0 | 3 | 3 | 1108.838 | 269.827 | -839.011 | -75.67 | 4.109440493353149 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-list-task-ready | query | protocol | 0 | 3 | 3 | 1076.081 | 284.735 | -791.346 | -73.54 | 3.779236834249389 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-next | query | protocol | 0 | 3 | 3 | 1115.025 | 280.931 | -834.094 | -74.80 | 3.9690351011458334 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-next-epic | query | protocol | 0 | 3 | 3 | 1108.976 | 275.790 | -833.186 | -75.13 | 4.021088509373074 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-epic | query | protocol | 0 | 3 | 3 | 1100.523 | 272.862 | -827.661 | -75.21 | 4.0332585702662875 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-epic-tree | query | protocol | 0 | 3 | 3 | 1107.295 | 277.515 | -829.780 | -74.94 | 3.990036574599572 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-phase | query | protocol | 0 | 3 | 3 | 1125.039 | 271.468 | -853.571 | -75.87 | 4.1442785153314565 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-phase-tree | query | protocol | 0 | 3 | 3 | 1130.680 | 279.384 | -851.296 | -75.29 | 4.04704635913295 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-task | query | protocol | 0 | 3 | 3 | 1173.955 | 268.319 | -905.636 | -77.14 | 4.375221285112123 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-task-tree | query | protocol | 0 | 3 | 3 | 1149.566 | 271.037 | -878.529 | -76.42 | 4.241361880481263 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-query-show-task-why | query | protocol | 0 | 3 | 3 | 1148.745 | 276.223 | -872.522 | -75.95 | 4.158759408159349 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-cleanup-dry-run | repair | protocol | 0 | 3 | 3 | 1150.631 | 296.338 | -854.293 | -74.25 | 3.8828331162388894 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-cleanup-write | repair | protocol | 0 | 3 | 3 | 1145.742 | 313.315 | -832.427 | -72.65 | 3.6568373681438806 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-check | repair | protocol | 1 | 3 | 3 | 1087.331 | 293.485 | -793.846 | -73.01 | 3.704894628345571 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-check-targeted | repair | protocol | 1 | 3 | 3 | 1090.371 | 263.955 | -826.416 | -75.79 | 4.130897312041826 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-write | repair | protocol | 0 | 3 | 3 | 3085.423 | 695.550 | -2389.873 | -77.46 | 4.4359470922291715 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-format-write-targeted | repair | protocol | 0 | 3 | 3 | 2915.040 | 447.573 | -2467.467 | -84.65 | 6.512993411130698 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-index-dry-run | repair | protocol | 0 | 3 | 3 | 1137.732 | 285.418 | -852.314 | -74.91 | 3.986195684925267 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-index-write | repair | protocol | 0 | 3 | 3 | 1117.768 | 298.773 | -818.995 | -73.27 | 3.7411948201477374 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-migrate-spec-refs-dry-run | repair | protocol | 0 | 3 | 3 | 1981.682 | 373.077 | -1608.605 | -81.17 | 5.311723853252814 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-repair-migrate-spec-refs-write | repair | protocol | 0 | 3 | 3 | 1978.366 | 388.490 | -1589.876 | -80.36 | 5.092450256119848 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-create-epic | write | protocol | 0 | 3 | 3 | 1116.642 | 319.835 | -796.807 | -71.36 | 3.4913064548908035 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| protocol-write-create-phase | write | protocol | 0 | 3 | 3 | 1113.807 | 309.954 | -803.853 | -72.17 | 3.593459029404363 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-create-plan | write | protocol | 0 | 3 | 3 | 1129.343 | 321.996 | -807.347 | -71.49 | 3.5073199667076613 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| protocol-write-create-spec | write | protocol | 0 | 3 | 3 | 1138.816 | 326.481 | -812.335 | -71.33 | 3.4881539813955484 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| protocol-write-create-task | write | protocol | 0 | 3 | 3 | 1132.032 | 316.934 | -815.098 | -72.00 | 3.571822524563473 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-epic | write | protocol | 0 | 3 | 3 | 1124.926 | 331.515 | -793.411 | -70.53 | 3.3932883881573987 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-phase | write | protocol | 0 | 3 | 3 | 1170.862 | 326.080 | -844.782 | -72.15 | 3.5907200686947993 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-plan | write | protocol | 0 | 3 | 3 | 1436.009 | 338.512 | -1097.497 | -76.43 | 4.24212140190008 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-spec | write | protocol | 0 | 3 | 3 | 1123.473 | 311.335 | -812.138 | -72.29 | 3.608566335297991 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-edit-task | write | protocol | 0 | 3 | 3 | 1166.445 | 313.804 | -852.641 | -73.10 | 3.7171132299142142 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-blocked-by-add | write | protocol | 0 | 3 | 3 | 2071.918 | 403.029 | -1668.889 | -80.55 | 5.1408657937766264 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-blocked-by-remove | write | protocol | 0 | 3 | 3 | 2079.329 | 390.732 | -1688.597 | -81.21 | 5.321624540605837 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-derives-from-add | write | protocol | 0 | 3 | 3 | 2071.505 | 397.388 | -1674.117 | -80.82 | 5.212802097697968 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-derives-from-remove | write | protocol | 0 | 3 | 3 | 2069.204 | 380.398 | -1688.806 | -81.62 | 5.439576443619577 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-parent-add | write | protocol | 0 | 3 | 3 | 2051.114 | 398.965 | -1652.149 | -80.55 | 5.141087564072037 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-parent-remove | write | protocol | 0 | 3 | 3 | 2067.082 | 389.211 | -1677.871 | -81.17 | 5.3109547263566546 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-satisfies-add | write | protocol | 0 | 3 | 3 | 2069.039 | 390.970 | -1678.069 | -81.10 | 5.292065887408241 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-satisfies-remove | write | protocol | 0 | 3 | 3 | 2100.783 | 383.518 | -1717.265 | -81.74 | 5.47766467284456 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-spec-trace-add | write | protocol | 0 | 3 | 3 | 2056.077 | 387.098 | -1668.979 | -81.17 | 5.311515430201138 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| protocol-write-link-spec-trace-remove | write | protocol | 0 | 3 | 3 | 2044.774 | 374.462 | -1670.312 | -81.69 | 5.4605647569045725 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-epic | query | argv | 0 | 3 | 3 | 1786.729 | 285.444 | -1501.285 | -84.02 | 6.259472961421505 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task | query | argv | 0 | 3 | 3 | 1087.098 | 284.700 | -802.398 | -73.81 | 3.818398314014752 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task-blocked | query | argv | 0 | 3 | 3 | 1091.154 | 281.119 | -810.035 | -74.24 | 3.881466567539013 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task-filters | query | argv | 0 | 3 | 3 | 1082.101 | 273.694 | -808.407 | -74.71 | 3.9536891565032484 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-list-task-ready | query | argv | 0 | 3 | 3 | 1097.106 | 295.680 | -801.426 | -73.05 | 3.710450487012987 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-next | query | argv | 0 | 3 | 3 | 1111.793 | 278.710 | -833.083 | -74.93 | 3.9890674895052203 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-next-epic | query | argv | 0 | 3 | 3 | 1111.900 | 283.057 | -828.843 | -74.54 | 3.928184075998827 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-epic | query | argv | 0 | 3 | 3 | 1123.134 | 282.588 | -840.546 | -74.84 | 3.974457514119495 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-epic-tree | query | argv | 0 | 3 | 3 | 1117.144 | 284.581 | -832.563 | -74.53 | 3.9255747924141104 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-phase | query | argv | 0 | 3 | 3 | 1153.045 | 278.004 | -875.041 | -75.89 | 4.147584207421476 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-phase-tree | query | argv | 0 | 3 | 3 | 1144.080 | 277.457 | -866.623 | -75.75 | 4.123449759782597 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-task | query | argv | 0 | 3 | 3 | 1191.890 | 274.085 | -917.805 | -77.00 | 4.348614480909208 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-task-tree | query | argv | 0 | 3 | 3 | 1153.547 | 280.941 | -872.606 | -75.65 | 4.106011582503088 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| query-show-task-why | query | argv | 0 | 3 | 3 | 1131.221 | 276.093 | -855.128 | -75.59 | 4.097246217759958 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-cleanup-dry-run | repair | argv | 0 | 3 | 3 | 1180.591 | 302.417 | -878.174 | -74.38 | 3.9038513046554923 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-cleanup-write | repair | argv | 0 | 3 | 3 | 1147.665 | 322.201 | -825.464 | -71.93 | 3.561953563148469 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-format-check | repair | argv | 1 | 3 | 3 | 1114.030 | 292.569 | -821.461 | -73.74 | 3.8077513338733766 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-format-check-targeted | repair | argv | 1 | 3 | 3 | 1082.125 | 266.011 | -816.114 | -75.42 | 4.067970873384935 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-format-write | repair | argv | 0 | 3 | 3 | 3111.570 | 688.533 | -2423.037 | -77.87 | 4.519129802057418 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-format-write-targeted | repair | argv | 0 | 3 | 3 | 2856.058 | 444.702 | -2411.356 | -84.43 | 6.42240871415015 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-index-dry-run | repair | argv | 0 | 3 | 3 | 1130.419 | 287.967 | -842.452 | -74.53 | 3.9255157709043056 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-index-write | repair | argv | 0 | 3 | 3 | 1122.012 | 305.767 | -816.245 | -72.75 | 3.669499978741983 | 4 | 4 | 4 | 4 | 4 | 4 | 4 |
| repair-migrate-spec-refs-dry-run | repair | argv | 0 | 3 | 3 | 2032.092 | 368.197 | -1663.895 | -81.88 | 5.519034647213313 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| repair-migrate-spec-refs-write | repair | argv | 0 | 3 | 3 | 1973.636 | 382.665 | -1590.971 | -80.61 | 5.157607829302392 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-create-epic | write | argv | 0 | 3 | 3 | 1127.516 | 325.000 | -802.516 | -71.18 | 3.4692800000000004 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| write-create-phase | write | argv | 0 | 3 | 3 | 1129.493 | 314.015 | -815.478 | -72.20 | 3.5969396366415616 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-create-plan | write | argv | 0 | 3 | 3 | 1133.299 | 331.690 | -801.609 | -70.73 | 3.4167415357713526 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| write-create-spec | write | argv | 0 | 3 | 3 | 1136.005 | 324.502 | -811.503 | -71.43 | 3.500764247986145 | 4 | 4 | 0 | 4 | 0 | 4 | 0 |
| write-create-task | write | argv | 0 | 3 | 3 | 1124.451 | 316.661 | -807.790 | -71.84 | 3.5509614382573162 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-epic | write | argv | 0 | 3 | 3 | 1116.018 | 317.328 | -798.690 | -71.57 | 3.5169225533202244 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-phase | write | argv | 0 | 3 | 3 | 1166.660 | 319.119 | -847.541 | -72.65 | 3.6558775879844196 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-plan | write | argv | 0 | 3 | 3 | 1436.409 | 329.769 | -1106.640 | -77.04 | 4.355803607980132 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-spec | write | argv | 0 | 3 | 3 | 1139.465 | 322.335 | -817.130 | -71.71 | 3.535033427955388 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-edit-task | write | argv | 0 | 3 | 3 | 1189.467 | 317.374 | -872.093 | -73.32 | 3.747840087719851 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-blocked-by-add | write | argv | 0 | 3 | 3 | 2054.256 | 393.198 | -1661.058 | -80.86 | 5.224482321883631 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-blocked-by-remove | write | argv | 0 | 3 | 3 | 2056.420 | 392.900 | -1663.520 | -80.89 | 5.233952659709851 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-derives-from-add | write | argv | 0 | 3 | 3 | 2046.757 | 403.497 | -1643.260 | -80.29 | 5.072545768617858 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-derives-from-remove | write | argv | 0 | 3 | 3 | 2070.349 | 384.950 | -1685.399 | -81.41 | 5.378228341343032 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-parent-add | write | argv | 0 | 3 | 3 | 2033.149 | 392.528 | -1640.621 | -80.69 | 5.179627950108017 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-parent-remove | write | argv | 0 | 3 | 3 | 2052.307 | 394.465 | -1657.842 | -80.78 | 5.2027607012028945 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-satisfies-add | write | argv | 0 | 3 | 3 | 2057.277 | 395.566 | -1661.711 | -80.77 | 5.200843854122954 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-satisfies-remove | write | argv | 0 | 3 | 3 | 2069.999 | 384.751 | -1685.248 | -81.41 | 5.380100376607208 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-spec-trace-add | write | argv | 0 | 3 | 3 | 2026.805 | 387.265 | -1639.540 | -80.89 | 5.233638464617252 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
| write-link-spec-trace-remove | write | argv | 0 | 3 | 3 | 2040.547 | 375.976 | -1664.571 | -81.57 | 5.427333127646445 | 4 | 4 | 4 | 4 | 0 | 4 | 0 |
