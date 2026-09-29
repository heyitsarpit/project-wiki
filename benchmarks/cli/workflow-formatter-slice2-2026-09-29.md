# Formatter performance slice 2 — 2026-09-29

## Change and source identity

Added a fast path in `wrapBlockTextLine`: lines at or below the existing 100 UTF-16-code-unit limit return before the function allocates a code-point array. Longer lines retain the existing wrap algorithm. The exact-output regressions cover 98/100/102-code-unit astral-text boundaries and the existing CJK code-unit behavior.

Both benchmark JSON files record `HEAD=e9ba7b5c6ca4363f0b577a906e4250a82c810da1` and fingerprint `src/workflow-artifacts.ts` plus its public regression tests in `src/test/workflow-artifacts.test.ts`. The after record's source-and-test diff SHA-256 is `bf9989a713d7ee9dd229c112e3d4c035d584cd59b2708d3bac23ff2dfa52548b`, matching those paths in committed candidate `49980274c6a3b45c3a801a87657d62af160f6601`; the candidate source file diff alone is `a82f14bf9205f74e238511a7512f27ef39825771257444903bfeaa3ff18224a5`. The benchmark runner now fingerprints the same implementation and test paths. The CSV was regenerated from the corrected JSON metadata; timings and outputs are unchanged.

The fixture archive is `benchmarks/cli/fixtures/workflow-cli-bun-packaging-fixture-2026-09-29.tar.gz`, SHA-256 `04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef`. Extracted archive contents and the benchmark's `/tmp/workflow-cli-bench.R2NpxP` both verify as 69 files with fixture SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`.

## Paired measurements

Runtime: Node `v24.21.0`, macOS `24.6.0`, arm64, Apple M4 Pro (12 logical CPUs). Each route ran in a fresh Node process. The runner used 2 warmups and 20 sequential, round-robin samples per route and revision. It measures process spawn through exit; fixture cloning for writes is outside the timed interval. The reported median is nearest-rank p50 (`ceil(0.5 × N)`), as is p95 (`ceil(0.95 × N)`). Baseline capture: 19:34:47 IST. After capture: 19:42:57 IST.

| Route | Before median / p95 | After median / p95 | Raw speedup `N×` |
| --- | ---: | ---: | ---: |
| Full `repair format --check` | 294.781 / 300.434 ms | 282.958 / 285.597 ms | 1.0418× |
| Targeted Spec `--check` | 259.388 / 262.242 ms | 257.684 / 262.072 ms | 1.0066× |
| Full `repair format --write` | 652.258 / 656.768 ms | 640.993 / 644.911 ms | 1.0176× |
| Targeted Spec `--write` | 323.581 / 327.851 ms | 323.291 / 326.492 ms | 1.0009× |

All four routes retained exact exit, stdout, and stderr parity. Check routes returned exit 1 because the fixture intentionally contains noncanonical files; writes returned exit 0. Full check is the clearest measured gain. The sub-2% write and targeted deltas may be within run-to-run variation and are not claimed as material gains.

The full-check API CPU profile sampled `wrapBlockTextLine` at 12.959 ms self time (35 samples) before the change. It was absent from the after profile's top application self-time frames. CPU profiles use V8 sampling at 250 μs and include profiler overhead; these samples support target selection and are not wall-time measurements.

## Reproduction and artifacts

To reproduce, use a clean base worktree at `e9ba7b5` and a candidate worktree containing this formatter change. Extract the committed fixture archive into a fresh `/tmp/workflow-cli-bench.R2NpxP` and run `nub run build` in both worktrees. Then run the existing benchmark runner once in each tree:

```sh
FORMAT_CANDIDATE_ROOT=/absolute/path/to/candidate-worktree
FORMAT_BASE_ROOT=/absolute/path/to/base-worktree
node "$FORMAT_CANDIDATE_ROOT/benchmarks/cli/workflow-formatter-targeted-projection-2026-09-29.mjs" "$FORMAT_BASE_ROOT" slice2-before
node "$FORMAT_CANDIDATE_ROOT/benchmarks/cli/workflow-formatter-targeted-projection-2026-09-29.mjs" "$FORMAT_CANDIDATE_ROOT" slice2-after
node "$FORMAT_CANDIDATE_ROOT/benchmarks/cli/export-workflow-formatter-samples.mjs" \
  "$FORMAT_BASE_ROOT/benchmarks/cli/workflow-formatter-targeted-projection-2026-09-29-slice2-before.json" \
  "$FORMAT_CANDIDATE_ROOT/benchmarks/cli/workflow-formatter-targeted-projection-2026-09-29-slice2-after.json" \
  "$FORMAT_CANDIDATE_ROOT/benchmarks/cli/workflow-formatter-slice2-2026-09-29.csv"
```

The runner expects the fixture at `/tmp/workflow-cli-bench.R2NpxP` and verifies its full content hash before and after timing. Extract the archive with `tar -xzf benchmarks/cli/fixtures/workflow-cli-bun-packaging-fixture-2026-09-29.tar.gz -C /tmp/workflow-cli-bench.R2NpxP` after creating that directory. The two captures were sequential rather than interleaved, and the runner stores output hashes rather than the full formatted write-tree snapshots; small timing deltas should therefore be treated cautiously.

- [Before samples](workflow-formatter-targeted-projection-2026-09-29-slice2-before.json) and [after samples](workflow-formatter-targeted-projection-2026-09-29-slice2-after.json)
- [CSV samples](workflow-formatter-slice2-2026-09-29.csv) and [CSV exporter](export-workflow-formatter-samples.mjs)
- [Before profiles](workflow-formatter-hotpath-2026-09-29-slice2-before-profiles.json) and [after profiles](workflow-formatter-hotpath-2026-09-29-slice2-after-profiles.json), with corresponding raw `.cpuprofile` files in this directory

This slice makes no 10× claim. It measures an incremental full-check improvement on one fixed fixture and one macOS runtime.
