# CLI performance

Commit rows show commit time; benchmark rows show start time; active rows show latest status. All times are IST. Speedup is baseline time ÷ current time; baseline rows are `1.00x`.

| Date       | Local time (IST) | Commit / run          | Slice                                        | Measurement                                                                |                Speedup | Limit                                                                                                                                                                                                  |
| ---------- | ---------------: | --------------------- | -------------------------------------------- | -------------------------------------------------------------------------- | ---------------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-09-29 |         14:51:03 | `dff0a03` → `170d130` | Root help/version bootstrap                  | `--help` 154.190 → 21.403 ms; `--version` 154.681 → 21.228 ms              |          7.20x / 7.29x | 30 samples; byte-identical output; 17.960 ms Node floor puts 10x below this launch model; [profile](benchmarks/cli/workflow-cli-fast-path-2026-09-29-findings.md)                                      |
| 2026-09-29 |         13:38:39 | `28c6ebe` → `dff0a03` | Whole CLI, 111 routes                        | Median route 3.70x; 100 faster, 11 slower; formatter 3.88–6.25x            |                  3.70x | 444/444 exit and byte-count parity; only 60 exact hashes, 384 stdout differences unclassified; [full comparison](benchmarks/cli/workflow-cli-28c6ebe-to-dff0a03-2026-09-29/workflow-cli-comparison.md) |
| 2026-09-29 |         13:35:41 | `28c6ebe` → `dff0a03` | Cold CLI startup audit                       | `--help` 156.4 → 155.4 ms; `--version` 156.7 → 156.0 ms                    |          1.01x / 1.00x | 30 fresh-process samples/case/revision; 18.8 ms Node floor makes 10x impossible on this launch model                                                                                                   |
| 2026-09-29 |         13:09:54 | `dff0a03`             | Formatter renders only the selected artifact | 67/67 focused tests passed                                                 |                    n/a | Matched end-to-end timing pending                                                                                                                                                                      |
| 2026-09-29 |         13:07:48 | `49441be`             | Skip duplicate workflow link-graph scan      | Candidate graph pass 1 → 0; pre-change 1,025-task route was 1.78 s         |                    n/a | After timing pending; no speedup claimed                                                                                                                                                               |
| 2026-09-29 |         13:07:48 | `fecebef`             | Filter tasks before query sorting            | Profile: 40 list calls ~7.5 ms; 40 non-tree show calls ~10.5 ms            |                    n/a | Opportunity profile, not a before/after comparison                                                                                                                                                     |
| 2026-09-29 |         13:07:48 | `abd3490`             | Reduce import normalization copies           | 10k entries / 3.02 MB: 4.20 → 3.50 ms                                      |                  1.20x | Synthetic workload; noisy single comparison                                                                                                                                                            |
| 2026-09-29 |         13:04:25 | `75c4992`             | Reuse legacy wrap-marker scan                | 66 artifacts / 25,746 lines: 1.13 → 0.33 s; sampled CPU 1,092.8 → 295.9 ms | 3.42x wall / 3.69x CPU | One profiled run per revision; regex samples 640.7 ms → absent                                                                                                                                         |

## Pre-optimization baseline

`28c6ebe` is the packed CLI baseline before the performance slices. [Full route comparison and per-route JSON/CSV](benchmarks/cli/workflow-cli-28c6ebe-to-dff0a03-2026-09-29/workflow-cli-comparison.md) contain the raw results; these representative medians anchor comparisons.

| Date       | Local time (IST) | Commit    | Route                                |      Baseline median | Speedup |
| ---------- | ---------------: | --------- | ------------------------------------ | -------------------: | ------: |
| 2026-09-29 |         13:35:41 | `28c6ebe` | Root `--help` / `--version`          |     156.4 / 156.7 ms |   1.00x |
| 2026-09-29 |         13:38:39 | `28c6ebe` | `check-root-flag`; `query-list-task` | 1,045.6 / 1,087.1 ms |   1.00x |
| 2026-09-29 |         13:38:39 | `28c6ebe` | Format check / targeted check        | 1,114.0 / 1,082.1 ms |   1.00x |
| 2026-09-29 |         13:38:39 | `28c6ebe` | Format write / targeted write        | 3,111.6 / 2,856.1 ms |   1.00x |
| 2026-09-29 |         13:38:39 | `28c6ebe` | Link add; data import write          | 2,033.1 / 2,010.1 ms |   1.00x |

## In progress

| Date       | Local time (IST) | Work                      | Status                                                                                     | Speedup |
| ---------- | ---------------: | ------------------------- | ------------------------------------------------------------------------------------------ | ------: |
| 2026-09-29 |            15:01 | CLI output hash forensics | Same-root replay and alternate-root normalization match; legacy formatter controls pending | pending |

## Measurement controls

- Formatter regression fixture: SHA `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`; Node 24.21.0, macOS arm64, Apple M4 Pro. At `28c6ebe`: small check 172.3 ms, large check 1,043.5 ms, targeted check 1,030.0 ms. This is a pre-fix regression baseline, not a measurement of the later formatter slice.
- The earlier `bd8df745` → `dff0a03` eight-route comparison used different revisions and is not comparable. Do not use it as a speedup claim.
- Do not claim a whole-CLI 10× improvement until matched packed-binary runs complete.
