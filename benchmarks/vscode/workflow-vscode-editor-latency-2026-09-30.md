# VS Code editor latency

Run started 2026-09-30, 03:36:49 IST on 2026-09-30.

Baseline: `cb8bff519674b67d7eca396279710ace201bd2aa` (`cb8bff5`). Candidate: `b284279cc8ed9a39960d4cce0cb52bac5faa98b9` (`b284279`).

Fixture: 8 files, 465 lines; SHA-256 over sorted relative paths and bytes with NUL separators: `89019edb94a0ff6478b5664e3438656c3473512eab47a172675e6ac29c2d46f4`.

## Measured routes

| Route                        | Baseline p50 (ms) | Candidate p50 (ms) | Baseline p90 (ms) | Candidate p90 (ms) | Median paired ratio | Signature parity |
| ---------------------------- | ----------------: | -----------------: | ----------------: | -----------------: | ------------------: | ---------------- |
| coldFirstDiagnostics         |           178.654 |            172.727 |           192.112 |            204.927 |              1.056× | 20/20 pairs      |
| warmHover                    |             8.828 |              1.035 |            11.562 |              1.139 |              8.718× | 20/20 pairs      |
| crossFileDefinition          |             1.338 |              0.730 |             3.787 |              1.165 |              2.029× | 20/20 pairs      |
| unchangedDocumentDiagnostics |             2.104 |              4.970 |             2.910 |             17.286 |              0.461× | 20/20 pairs      |
| editToDiagnosticPublication  |            52.914 |             51.255 |            53.256 |             52.358 |              1.026× | 20/20 pairs      |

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

- [Runner](workflow-vscode-editor-latency-2026-09-30.mjs) · [JSON](workflow-vscode-editor-latency-2026-09-30.json) · [CSV](workflow-vscode-editor-latency-2026-09-30.csv)
- Baseline bundle SHA-256: `642c8fd244172de4bf4984e3822a38ffb91930a8a223058ecd4d218e4740b153` (6 files). Candidate bundle SHA-256: `0cc13c3e2e8c8e58e05e8ca3aa71133a99e59bb85792daa0fcde6d1da7a281b9` (6 files).
