# CLI performance

Measurements are slice-specific; a speedup is claimed only where the same workload was measured before and after.

| Date | Commit | Slice | Measurement | Limit |
|---|---|---|---|---|
| 2026-09-29 | `dff0a03` | Formatter renders only the selected artifact | 67/67 focused tests passed | Matched end-to-end timing pending |
| 2026-09-29 | `28c6ebe` → `dff0a03` | Cold CLI startup audit | `--help` 156.4 → 155.4 ms (1.01×); `--version` 156.7 → 156.0 ms (1.00×) | 30 fresh-process samples/case/revision; 18.8 ms Node floor makes 10× impossible on this launch model |
| 2026-09-29 | `49441be` | Skip duplicate workflow link-graph scan | Candidate graph pass 1 → 0; pre-change 1,025-task route was 1.78 s | After timing pending; no speedup claimed |
| 2026-09-29 | `fecebef` | Filter tasks before query sorting | Profile: 40 list calls ~7.5 ms; 40 non-tree show calls ~10.5 ms | Opportunity profile, not a before/after comparison |
| 2026-09-29 | `abd3490` | Reduce import normalization copies | 10k entries / 3.02 MB: 4.20 → 3.50 ms (**1.20×**, 16.7% less time) | Synthetic workload; noisy single comparison |
| 2026-09-29 | `75c4992` | Reuse legacy wrap-marker scan | 66 artifacts / 25,746 lines: 1.13 → 0.33 s (**3.42×**); sampled CPU 1,092.8 → 295.9 ms (**3.69×**) | One profiled run per revision; regex samples 640.7 ms → absent |

## In progress

| Date | Work | Status |
|---|---|---|
| 2026-09-29 | CLI startup fast path | Prototype pending matched timing; single-process 10× target is below the measured Node floor |
| 2026-09-29 | Whole-CLI benchmark | 28c6 baseline running; matched dff0 matrix queued |

## Measurement controls

- Formatter regression fixture: SHA `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`; Node 24.21.0, macOS arm64, Apple M4 Pro. At `28c6ebe`: small check 172.3 ms, large check 1,043.5 ms, targeted check 1,030.0 ms. This is a pre-fix regression baseline, not a measurement of the later formatter slice.
- The earlier `bd8df745` → `dff0a03` eight-route comparison used different revisions and is not comparable. Do not use it as a speedup claim.
- Do not claim a whole-CLI 10× improvement until matched packed-binary runs complete.
