# main-effect-bundle: repair-format-write-targeted

Started 2026-09-30T09:43:05.297Z; v24.21.0, darwin/arm64. Two warmups per variant, 18 measured triads: three complete six-order cycles, actual position counts 6/6/6 for every variant. Arithmetic median and nearest-rank p95. Setup, byte inventories and full-check semantic comparisons are outside the timed spawn-to-exit interval.

| Variant | p50 ms | p95 ms |
| --- | ---: | ---: |
| baseline | 2803.480 | 2899.875 |
| parent | 308.854 | 331.179 |
| candidate | 259.166 | 281.724 |

Median paired parent/candidate ratio 1.1927; faster in 18/18 pairs. Exact normalized exit/stdout/stderr, complete file-byte inventory and full-check result parity in all triads. Strict cumulative gate: p50 ≤284.379 ms, median paired baseline/candidate ≥10× (observed 10.7679×), p95 ≤matched parent. **PASS**. Source/bundle hashes and raw invocation outputs are in [results.json](results.json); [CSV](samples.csv). One targeted-write route only; no aggregate claim.

## Scope and verification

This slice starts directly at actual main `889d0f22f3cb2ac79a28fb59ab95c045a97b5196` in `/private/tmp/spec-performance-main-next`, branch `codex/performance-main-next`. Matched parent is a fresh detached checkout at the same main commit. Candidate metadata is pre-commit at `889d0f2`, with exact source/bundle/config hashes distinguishing the patch. No prior paper-cut stack source, parser-loop fix, formatter micro-slice or deferred diagnostic-reuse source is included.

The pack configuration bundles `/^effect(?:\/|$)/` and keeps Langium/fs-ext external. A new isolated-package public CLI test covers output/exit for check, query, parser error, completions and JSON help. [Fresh-main profiles and red/green verification](../profile/report.md) explain the choice and causal compile-cost change. Three before/after profiles are directional, not adoption timings.

The measurement adaptation reuses the existing repository paper-cut harness instrumentation only; no application source is inherited from its `9ce68f0` origin. It preserves the named route, fixture, spawn-to-close timing and complete output capture, and adds 18-triad position assertions plus explicit checks that only the selected Spec changes. All 18 triads compare full root-normalized stdout/stderr/exit, full post-command file inventories and each variant's independent repository check. Setup and all parity checks are outside timing. With 18 samples, nearest-rank p95 is the observed maximum. No samples were discarded.

Native builds and startup/built-in tests 9/9 pass. CLI group 89/90: the one fake-daemon capability-fixture failure reproduces unchanged main; no test/protocol weakening. Focused lint/format/diff checks pass. Full suite was not run; no package-wide green claim. Main's existing dirty files are preserved. No merge; independent code review and verification follow this merge-ready commit.
