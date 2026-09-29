# Targeted format Phase Task projection results — 2026-09-29

## Change and evidence

Targeted formatting still parses every discovered candidate so an invalid unrelated artifact can block the request. The unselected Phase Task path now validates the same layout, semantic model, and diagnostics without constructing formatter/edit projection data: per-line render roles, source-field spans, suppressed-line sets, and ordered task field groups. Selected Phase Tasks still use the full analysis path.

The regression cases verify exact source-spanned `UNKNOWN_TASK_FIELD` diagnostic parity while a selected Spec renders, and verify a valid unselected Phase Task stays unchanged while the selected Spec is written byte-for-byte as `formatSpec` output.

## Timing controls

- Baseline: commit `5061a31ab418c2437360231fffc49f9cd86c5a8e`, with no source diff.
- Optimized: the same commit plus the two source files listed in the JSON's `codeState`; source diff SHA-256 `b08f3cb597b32a556eb6c587a3b7467796af87199f7c890844c8f38222de5568`.
- Fixture: 69 files, 25,746 lines, SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`; its hash was checked before and after each run.
- Runtime: Node `v24.21.0`, macOS `24.6.0`, arm64 Apple M4 Pro.
- Each route had two warmups and 20 measured fresh-process runs, sequential round-robin with no concurrent samples. Write routes start from a fresh copy of the fixture; copy time is excluded. The pristine fixture remains unchanged.
- Before and after runs have identical exit codes, stdout byte counts and SHA-256 hashes, and stderr byte counts and hashes for all four routes.

## Results

| Route                       |  Before median / p95 |   After median / p95 | Median change |
| --------------------------- | -------------------: | -------------------: | ------------: |
| `repair format --check` all | 299.062 / 303.013 ms | 297.526 / 301.801 ms |        -0.51% |
| Targeted Spec `--check`     | 271.851 / 280.628 ms | 262.520 / 266.999 ms |        -3.43% |
| `repair format --write` all | 693.088 / 705.604 ms | 687.168 / 691.826 ms |        -0.85% |
| Targeted Spec `--write`     | 455.396 / 462.176 ms | 454.047 / 459.039 ms |        -0.30% |

The targeted check improved by about 9.3 ms at the median. The write routes and full-repository controls moved by less than 1%, so those changes are within likely timing noise. Treat this as a modest targeted-check gain, not a general formatter speedup. No paired CPU-profile delta is claimed.

## Reproduction

Build the exact baseline or optimized source state, then run:

```sh
node benchmarks/cli/workflow-formatter-targeted-projection-2026-09-29.mjs "$PWD" before
node benchmarks/cli/workflow-formatter-targeted-projection-2026-09-29.mjs "$PWD" after
```

The runner requires the fixture at `/tmp/workflow-cli-bench.R2NpxP` with the recorded digest. It writes each run's raw samples and output hashes to the matching `...-before.json` or `...-after.json` file.
