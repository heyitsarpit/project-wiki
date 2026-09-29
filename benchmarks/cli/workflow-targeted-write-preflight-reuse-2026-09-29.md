# Targeted format write preflight reuse — 2026-09-29

## Result

Targeted `repair format --write <Spec path>` now reuses local diagnostics already retained by repository preflight for unselected canonical `.plan` and `.task` artifacts. It skips the redundant formatter-planning parse for those files. Selected rendering, Spec and Markdown validation, final proposed-repository validation, and transaction source/index rechecks remain unchanged.

On the fixed fixture, targeted write median time fell **12.53%** (448.347 ms to 392.170 ms, 56.177 ms). The check routes are unchanged controls and moved about 1.2–1.4% slower; do not treat those small shifts as a regression signal. Full write was effectively flat (-0.21%). These measurements support a targeted-write improvement, not a general formatter speedup.

| Route | Exit | Before median / p95 | After median / p95 | Median change | Stdout SHA-256 |
| --- | ---: | ---: | ---: | ---: | --- |
| `repair format --check` (all) | 1 | 293.101 / 296.814 ms | 296.746 / 300.923 ms | +1.24% | `735fdb6c0b8245daa956180f508fb447a7c7fdb3fccdcdca3897a57c1f9c4b76` |
| Targeted Spec `--check` | 1 | 258.433 / 263.212 ms | 262.095 / 264.787 ms | +1.42% | `cfb2a2535f0539b323bf29a04ae932b61f124bced8f4771d0079c033cfcd7fcb` |
| `repair format --write` (all) | 0 | 688.826 / 697.639 ms | 687.378 / 691.957 ms | -0.21% | `2cc105a18b8f4fe5f8dd3e67f24027c5405b4b7f13f5c2fbdf4e800f7c48a183` |
| Targeted Spec `--write` | 0 | 448.347 / 457.287 ms | 392.170 / 395.957 ms | **-12.53%** | `2f314bdce6101d3708a45affc83ec910c6f61171fd64b89faea8b84c8ea7b1c1` |

Every route had identical exit status, stdout bytes/hash, and stderr bytes/hash before and after. Stderr was empty for all routes. Exact stdout and stderr strings are included in each JSON record.

## Controls and provenance

- Before source: `619985184fbc7863122e69ad9176c1cb2573a3ee`; source diff from baseline SHA-256 is the empty-diff digest `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.
- After source: `5739510abdee3f39662046955c052a63dfd3746b`; `src` diff from baseline SHA-256 is `05dbd11f8721645803a30b2f8aa26aee8dee19fb63cd2809ab6658cccdd62451`.
- Built `dist` inventory: 138 files; before SHA-256 `ee42da0795327ee800a52f37e1df3e7c258132e8e849994a676d9726874c9f84`, after SHA-256 `b0f5fa21207ddc08ac1f0d5796fa88de91c037e57f6a6ceac0b86316adb06498`.
- Runner SHA-256: `b66e371ac601c8071b08ddc0835341972c53f5c3f3660f80d279b67e0255036d`.
- Fixture: 69 files, 25,746 lines, SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`. The pristine fixture was unchanged across each campaign. Write routes copied it to a disposable directory before timing; copy time was excluded.
- Runtime: Node `v24.21.0`, macOS `24.6.0`, arm64 Apple M4 Pro.
- Each revision had two warmups and 20 measured fresh-process samples per route. Routes ran sequentially in round-robin order with no concurrent CLI samples. Timings include process startup and exit.
- No paired CPU profile was captured for this slice. The gain is specifically the avoided redundant formatter-planning pass; repository admission and final proposed-repository validation still analyze the repository.

## Reproduction

From the repository root, build each exact commit before running its campaign:

```sh
git switch --detach 619985184fbc7863122e69ad9176c1cb2573a3ee
nub run build
node benchmarks/cli/workflow-targeted-write-preflight-reuse-2026-09-29.mjs "$PWD" before

git switch --detach 5739510abdee3f39662046955c052a63dfd3746b
nub run build
node benchmarks/cli/workflow-targeted-write-preflight-reuse-2026-09-29.mjs "$PWD" after
```

The runner requires `/tmp/workflow-cli-bench.R2NpxP` with the recorded digest. It checks exact output parity against the `before` JSON when creating the `after` record.
