# VS Code editor latency

> **INVALID / SUPERSEDED:** Preserve this run as raw evidence, but exclude its ratios from the performance ledger. It started at 04:47:50 IST while an orphaned VS Code Extension Host and specd child from this worktree were still alive (started 03:44 IST). PIDs 36593 and 36661 were later verified by command line and cwd, then terminated.

Run started 2026-09-30, 04:47:50 IST on 2026-09-30.

Baseline: `cb8bff519674b67d7eca396279710ace201bd2aa` (`cb8bff5`). Candidate: `57a30157cb4e3cd866a5fd6cff46cd93008b040c` (`57a3015`).

Fixture: 8 files, 465 lines; SHA-256 over sorted relative paths and bytes with NUL separators: `89019edb94a0ff6478b5664e3438656c3473512eab47a172675e6ac29c2d46f4`.

## Measured routes

| Route                        | Baseline p50 (ms) | Candidate p50 (ms) | Baseline p90 (ms) | Candidate p90 (ms) | Median paired ratio | Signature parity |
| ---------------------------- | ----------------: | -----------------: | ----------------: | -----------------: | ------------------: | ---------------- |
| coldFirstDiagnostics         |           180.194 |            197.277 |           196.126 |            210.278 |              0.930× | 20/20 pairs      |
| warmHover                    |             8.539 |              8.791 |            11.271 |             12.906 |              0.895× | 20/20 pairs      |
| crossFileDefinition          |             1.244 |              2.354 |             2.864 |              7.402 |              0.487× | 20/20 pairs      |
| unchangedDocumentDiagnostics |             2.139 |              5.250 |            10.859 |              7.061 |              0.427× | 20/20 pairs      |
| editToDiagnosticPublication  |            52.524 |             51.637 |            53.171 |             52.053 |              1.018× | 20/20 pairs      |

Exact parity signatures matched for 20/20 coldFirstDiagnostics, 20/20 warmHover, 20/20 crossFileDefinition, 20/20 unchangedDocumentDiagnostics, 20/20 editToDiagnosticPublication. The two pre-timing smoke samples also matched on all five routes. Diagnostic signatures include the preserved VS Code source label (`code-spec`).

No aggregate editor score is computed. The paired ratio is baseline latency divided by candidate latency for that one route; values below 1.000× mean the candidate was slower in that route.

## Method and limits

- VS Code 1.139.1; v24.21.0; darwin/arm64; Apple M4 Pro. Fixture root is fixed to `test/fixtures/vscode/input/repository`.
- Two discarded warmup Host runs per variant (four total), then 20 alternating paired samples. Pair 1 starts baseline-first, pair 2 candidate-first, alternating thereafter. Each sample launches a fresh Extension Development Host with its own short user-data directory.
- Cold first diagnostics starts the timer before extension activation and stops on the first `onDidChangeDiagnostics` publication for the scratch Spec. It includes extension activation and baseline LanguageClient or candidate daemon startup, but excludes VS Code/Electron process launch and window initialization.
- Warm hover and cross-file definition each have one untimed readiness request after diagnostics/edit probes; timing covers the next provider request. The definition route uses `specs/z/Shared.spec`, cursor offset +10 in `@spec.AlphaSpec.R1`, and expects `specs/a/Shared.spec` line 18, columns 5–7 (VS Code zero-based range: line 17, characters 4–6).
- Unchanged diagnostics times opening a second, unchanged invalid Spec until the same source-range diagnostic state is visible through `languages.getDiagnostics` (1 ms polling). Edit-to-diagnostic timing starts before `workspace.applyEdit` and stops on the diagnostic-clear publication event.
- The temporary diagnostic root has its own `spec.index` under `test/fixtures`, a directory pruned from the fixture daemon's repository inventory. It is removed with awaited teardown. The checked-in fixture's `spec.index` and source buffers remain untouched; exact hover and definition signatures are rechecked after the scratch edit/clear.
- Per-run OS/page cache is not reset. Two warmups reduce first-use effects; VS Code installation files and common OS file cache remain warm. Candidate and baseline bundles are prebuilt before timing; bundle builds and checkout are excluded.
- One macOS arm64 machine and one 8-file/465-line fixture were measured. No Windows run, large-repository run, or whole-editor 10× claim is supported.

## Raw artifacts

- [Runner](workflow-vscode-editor-latency-2026-09-30-recovery.mjs) · [JSON](workflow-vscode-editor-latency-2026-09-30-recovery.json) · [CSV](workflow-vscode-editor-latency-2026-09-30-recovery.csv)
- Baseline bundle SHA-256: `d22d7e283b6e2a552586f33b24719e25c60afd25398b525108471352672fdc9b` (6 files). Candidate bundle SHA-256: `3126712d6d38aad52e8c26fdf47a1fc41837be260b9ec0bb0971e2a9a31a724e` (6 files).
