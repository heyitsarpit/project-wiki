# Targeted formatter checked-diagnostic reuse benchmark

Status: **completed-with-gate-failures**
Route: repair-format-write-targeted on the pinned 69-file fixture; only specs/BenchSpec000A.spec may change.
Run bounds: 2026-09-30T06:16:00.594Z UTC (2026-09-30T11:46:00 IST (+05:30)) to 2026-09-30T06:19:32.964Z UTC (2026-09-30T11:49:32 IST (+05:30)).
Fixture: 69 files; SHA-256 35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33.
Measurement primitive SHA-256: 92f6a1cc97f1e1562bdbd9c0f75dff8222231c03250a35c7f5ec49619570823e.
Candidate source SHA-256: 1b5d23f1ead4251f102e43d66803afb27eab1c8aa7cd16fa105dca34340042c6.

## Built bundles

| Variant | Commit | Bundle SHA-256 | Files |
|---|---|---|---:|
| baseline | `28c6ebe931e8de9af7f4083161183dcee3cb3690` | `1d9845fc60585bf5e497473a3fc57d5eb85067d7c564c7c90ce5f9ae456028fc` | 1 |
| parent | `ce549c925bfa50658d8dea605ec7b77fb8a42922` | `1e659bd22dd729d6102bd407d671910a4c2cb5e2823f260e6dcfaf604f88adf6` | 2 |
| candidate | `ce549c925bfa50658d8dea605ec7b77fb8a42922` | `b0481ef0c5de2fb4698bfd3b99a68ead130c42616a0d56f96e87669190b5f825` | 2 |

## Route results

| Variant | n | p50 ms | p95 ms |
|---|---:|---:|---:|
| baseline | 20 | 2773.526 | 3431.559 |
| parent | 20 | 303.009 | 309.189 |
| candidate | 20 | 298.278 | 303.773 |

Candidate paired median speedup vs 28c6ebe: 9.336x.
Candidate paired median speedup vs ce549c9: 1.019x.

Gate limits: candidate p50 ≤284.379 ms (10x of the preserved 2,843.790 ms baseline p50); candidate p95 ≤306.659 ms (preserved immediate-parent p95). Raw paired median speedup must also be at least 10x.

## Parity and order

Measured order per triad: baseline>parent>candidate, parent>candidate>baseline, candidate>baseline>parent, baseline>candidate>parent, candidate>parent>baseline, parent>baseline>candidate, baseline>parent>candidate, parent>candidate>baseline, candidate>baseline>parent, baseline>candidate>parent, candidate>parent>baseline, parent>baseline>candidate, baseline>parent>candidate, parent>candidate>baseline, candidate>baseline>parent, baseline>candidate>parent, candidate>parent>baseline, parent>baseline>candidate, baseline>parent>candidate, parent>candidate>baseline. Every six-position cycle contains all variant permutations; the final block is truncated after 20 triads.
Warmups: 1 per variant, completed before measured triads.
Exact normalized stdout/stderr and exit parity: passed.
Selected-target post-write hashes: identical across all variants and samples.
Untouched-file and inventory parity: passed; only the selected Spec changed.

## Acceptance gates

- PASS: twentyTriads
- PASS: exactExitParity
- PASS: exactOutputParity
- PASS: selectedOutputParity
- PASS: untouchedFileParity
- FAIL: candidateP50AtMost10xTarget
- PASS: candidateP95AtMostParentLimit
- FAIL: rawPairedMedianSpeedupAtLeast10x

Raw per-invocation JSON/CSV files are under `raw-runs/`. The aggregate JSON and CSV retain each triad sample and its paired speedup. Historical cumulative measurements are not combined with this route-specific result.
