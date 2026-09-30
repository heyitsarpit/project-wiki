# VS Code editor latency

> **SUPERSEDED:** Preserve this run as raw evidence, but exclude its ratios from the performance ledger. The Extension Host ran in test mode and automatically enabled candidate-only sync tracing; the baseline did not include that instrumentation. The accepted rerun disables tracing by default and does not opt in.

Run started 2026-09-30, 05:28:17 IST on 2026-09-30.
This clean rerun supersedes the invalid raw run `workflow-vscode-editor-latency-2026-09-30-sync-scope`: An orphaned worktree Extension Host and specd child were alive during timing; stale PIDs 36593 and 36661 were verified by command line and cwd and terminated before this rerun.

Baseline: `cb8bff519674b67d7eca396279710ace201bd2aa` (`cb8bff5`). Candidate: `b391776078be6c7a594a70da250fab3b347894f7` (`b391776`).

Fixture: 8 files, 465 lines; SHA-256 over sorted relative paths and bytes with NUL separators: `89019edb94a0ff6478b5664e3438656c3473512eab47a172675e6ac29c2d46f4`.

## Measured routes

| Route                        | Baseline p50 (ms) | Candidate p50 (ms) | Baseline p90 (ms) | Candidate p90 (ms) | Median paired ratio | Signature parity |
| ---------------------------- | ----------------: | -----------------: | ----------------: | -----------------: | ------------------: | ---------------- |
| coldFirstDiagnostics         |           181.666 |            204.569 |           201.294 |            224.718 |              0.895× | 20/20 pairs      |
| warmHover                    |             8.683 |              0.944 |            12.178 |              1.210 |              9.503× | 20/20 pairs      |
| crossFileDefinition          |             1.293 |              0.633 |             2.951 |              2.157 |              1.348× | 20/20 pairs      |
| unchangedDocumentDiagnostics |             2.260 |              4.481 |             8.359 |              7.821 |              0.491× | 20/20 pairs      |
| editToDiagnosticPublication  |            52.919 |             51.755 |            53.319 |             52.434 |              1.023× | 20/20 pairs      |

Exact parity signatures matched for 20/20 coldFirstDiagnostics, 20/20 warmHover, 20/20 crossFileDefinition, 20/20 unchangedDocumentDiagnostics, 20/20 editToDiagnosticPublication. The two pre-timing smoke samples also matched on all five routes. Diagnostic signatures include the preserved VS Code source label (`code-spec`).

No aggregate editor score is computed. The paired ratio is baseline latency divided by candidate latency for that one route; values below 1.000× mean the candidate was slower in that route.

## Adapter sync work probe

A separate untimed Host regression opened `spec.index`, `specs/a/Shared.spec`, and `specs/z/Shared.spec`, then made one warm hover request. The pre-fix candidate (`57a3015`) attempted four buffer syncs (all three open documents plus the requested source again) and sent zero `editor/open` or `editor/change` notifications. This candidate (`b391776`) attempts one buffer sync for the requested source and also sends zero buffer-sync notifications. The provider still makes its one `editor/hover` request. This is a call-count probe, not a latency route.

## Method and limits

- VS Code 1.139.1; v24.21.0; darwin/arm64; Apple M4 Pro. Fixture root is fixed to `test/fixtures/vscode/input/repository`.
- Two discarded warmup Host runs per variant (four total), then 20 alternating paired samples. Pair 1 starts baseline-first, pair 2 candidate-first, alternating thereafter. Each sample launches a fresh Extension Development Host with its own short user-data directory.
- Cold first diagnostics starts the timer before extension activation and stops on the first `onDidChangeDiagnostics` publication for the scratch Spec. It includes extension activation and baseline LanguageClient or candidate daemon startup, but excludes VS Code/Electron process launch and window initialization.
- Warm hover and cross-file definition each have one untimed readiness request after diagnostics/edit probes; timing covers the next provider request. The definition route uses `specs/z/Shared.spec`, cursor offset +10 in `@spec.AlphaSpec.R1`, and expects `specs/a/Shared.spec` line 18, columns 5–7 (VS Code zero-based range: line 17, characters 4–6).
- Unchanged diagnostics times opening a second, unchanged invalid Spec until the same source-range diagnostic state is visible through `languages.getDiagnostics` (1 ms polling). Edit-to-diagnostic timing starts before `workspace.applyEdit` and stops on the diagnostic-clear publication event.
- The temporary diagnostic root has its own `spec.index` under `test/fixtures`, a directory pruned from the fixture daemon's repository inventory. It is removed with awaited teardown. The checked-in fixture's `spec.index` and source buffers remain untouched; exact hover and definition signatures are rechecked after the scratch edit/clear.
- This rerun began after confirming no related Extension Host/specd child remained; the prior contaminated PIDs were verified against this worktree and terminated. Host invocations are awaited sequentially. Per-run OS/page cache is not reset. Two warmups reduce first-use effects; VS Code installation files and common OS file cache remain warm. Candidate and baseline bundles are prebuilt before timing; bundle builds and checkout are excluded.
- One macOS arm64 machine and one 8-file/465-line fixture were measured. No Windows run, large-repository run, or whole-editor 10× claim is supported.

## Raw artifacts

- [Runner](workflow-vscode-editor-latency-2026-09-30-sync-scope-clean.mjs) · [JSON](workflow-vscode-editor-latency-2026-09-30-sync-scope-clean.json) · [CSV](workflow-vscode-editor-latency-2026-09-30-sync-scope-clean.csv)
- Baseline bundle SHA-256: `d22d7e283b6e2a552586f33b24719e25c60afd25398b525108471352672fdc9b` (6 files). Candidate bundle SHA-256: `d74f72e9da3631bc832f6b95ddf5c4e7aa6299296be417b07b2c4ee84e94be63` (6 files).
