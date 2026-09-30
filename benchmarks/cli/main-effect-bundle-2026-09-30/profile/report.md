# Fresh current-main profile and TDD evidence

Application base is **`889d0f22f3cb2ac79a28fb59ab95c045a97b5196`**, matching actual main at task start. Candidate and parent are fresh isolated worktrees; no `9ce68f0`/`bd8bf25` application stack, parser maintenance, formatter micro-slices or deferred diagnostics reuse is included. Main's dirty `.gitignore` and untracked `test/fixtures/fuzz/cli-argv-path/` remain untouched.

The current ledger/raw matched evidence had targeted-write p50 299.595 ms and paired cumulative 9.414×, while the fixed target remains 284.379 ms. Historical lazy-check and formatter profiles are directional only. Three new exact-route packed-CLI parent profiles from `889d0f2` were captured before implementation; three candidate profiles follow the unprofiled gate run. Each uses a fresh copy of the unchanged 69-file fixture, exact targeted-write argv, and 1 ms V8 sampling. All exit 0. [Parent metadata](parent-runs.json), [candidate metadata](candidate-runs.json), [capture](capture.mjs), [aggregation](analyze.py), [function JSON](aggregate-functions.json), [CSV](aggregate-functions.csv).

| Sampled CPU metric             | Fresh main parent range ms |                      Candidate range ms |
| ------------------------------ | -------------------------: | --------------------------------------: |
| ESM compile self (all modules) |              43.374–57.664 |                           20.957–22.584 |
| External Effect frame self     |              27.001–35.001 | 0 (frames move into application bundle) |
| Discovery inclusive            |             95.625–104.001 |                           89.999–93.666 |
| GC self                        |              17.500–24.999 |                           14.918–20.126 |

These noninterleaved CPU captures are causal/directional evidence, not adoption timings. Inclusive frames overlap; no profile costs are summed. External Effect frame self disappearing establishes the packaging boundary, not zero Effect evaluation. The existing required discovery CPU is retained; the avoidable import graph is addressed without parser/service splits.

## Public red/green seam

A new installed-package CLI test copies the packed `dist/workflow-cli` tree into its real package layout, with Langium/fs-ext dependencies available and no external Effect package. It compares public output/exit with the native CLI for check, task query, parser error, completions and JSON help. Temporary paths are canonicalized; Windows directory links use junctions. Genuine [red](red.txt) on unchanged pack configuration fails check with `Cannot find package 'effect'`, exit 1 vs 0. After bundling Effect root and all subpaths, [green](green.txt) passes 9/9 startup/built-in tests, including the five contract cases. The same Effect parser/schema/executors remain; Langium and native fs-ext remain external, with the package's Effect dependency retained for library/specd consumers.

Native prepack/build passes for fresh parent and candidate; preserved `28c6ebe` also rebuilt. [CLI group](cli-tests.txt): 90 tests, 89 pass, 1 fail. The failure `workflow check uses a compatible specd check result` reproduces on unchanged main ([parent daemon suite](parent-daemon-tests.txt): 4/5), with the same fake-daemon initialize-only result. Its protocol fixture omits current capability validation requirements; it is not weakened or repaired by this packing slice. Focused source/test/benchmark lint passes ([log](lint.txt)); formatting and diff checks pass. No full package-wide green claim or full-suite run in this slice.

[Matched route report](../matched/report.md) is the performance gate. Only Node v24.21.0/macOS arm64 measured. No Bun or cross-route composite claim.
