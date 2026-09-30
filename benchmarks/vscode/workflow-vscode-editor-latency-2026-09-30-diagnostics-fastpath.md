# VS Code editor latency

Run started 2026-09-30, 08:15:55 IST on 2026-09-30.
Disposition: INCONCLUSIVE — NOT ACCEPTED. The paired results do not support a reliable speedup claim.
This is a new source-revision pair. Earlier performance rows and raw benchmark artifacts remain preserved below and in their original files.

Baseline: `f620f67e435003f3574e5bb16b12e322129f62a9` (`f620f67`). Candidate: `4540a95dcf2698d092d7a80f95a81fea835cd01f` (`4540a95`).

Fixture: 8 files, 465 lines; SHA-256 over sorted relative paths and bytes with NUL separators: `89019edb94a0ff6478b5664e3438656c3473512eab47a172675e6ac29c2d46f4`.

## Measured routes

| Route | Baseline p50 (ms) | Candidate p50 (ms) | Baseline p95 (ms) | Candidate p95 (ms) | Median paired ratio | Signature parity |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| coldFirstDiagnostics | 198.501 | 196.888 | 212.973 | 207.271 | 1.030× | 20/20 pairs |
| warmHover | 0.913 | 0.921 | 0.983 | 1.075 | 1.001× | 20/20 pairs |
| crossFileDefinition | 0.651 | 0.617 | 1.212 | 1.184 | 1.044× | 20/20 pairs |
| unchangedDocumentDiagnostics | 5.551 | 4.726 | 27.347 | 39.456 | 1.167× | 20/20 pairs |
| editToDiagnosticPublication | 51.407 | 51.821 | 52.400 | 52.545 | 0.997× | 20/20 pairs |

Exact parity signatures matched for 20/20 coldFirstDiagnostics, 20/20 warmHover, 20/20 crossFileDefinition, 20/20 unchangedDocumentDiagnostics, 20/20 editToDiagnosticPublication. The two pre-timing smoke samples also matched on all five routes. Diagnostic signatures include the preserved VS Code source label (`code-spec`).

No aggregate editor score is computed. The paired ratio is baseline latency divided by candidate latency for that one route; values below 1.000× mean the candidate was slower in that route.

## Cache reuse and freshness behavior

Diagnostic requests still run full disk reconciliation before checked-snapshot reuse. Reuse requires the reconciled workspace version and effective unsaved overlay projection to match. Hover and definition use the current watcher-maintained workspace snapshot plus effective overlays. TDD coverage verifies unchanged overlays, changed unsaved source with exact ranges, external disk drift with exact diagnostic ranges, unsaved `spec.index`, watcher-applied definition changes, and disk-only checks.

Unchanged-document diagnostics were faster in 12/20 pairs; median paired candidate-minus-baseline delta was -0.717 ms. By order, the median delta was `baseline>candidate`: 0.381 ms; `candidate>baseline`: -1.973 ms. The p95 increased despite the p50 gain, and the order effect makes the size of that gain uncertain. No aggregate editor speedup is claimed.

## Method and limits

- VS Code 1.139.1; v24.21.0; darwin/arm64; Apple M4 Pro. Fixture root is fixed to `test/fixtures/vscode/input/repository`.
- Two discarded warmup Host runs per variant (four total), then 20 alternating paired samples. Pair 1 starts baseline-first, pair 2 candidate-first, alternating thereafter. Each sample launches a fresh Extension Development Host with its own short user-data directory.
- Cold first diagnostics starts the timer before extension activation and stops on the first `onDidChangeDiagnostics` publication for the scratch Spec. It includes extension activation and baseline LanguageClient or candidate daemon startup, but excludes VS Code/Electron process launch and window initialization.
- Warm hover and cross-file definition each have one untimed readiness request after diagnostics/edit probes; timing covers the next provider request. The definition route uses `specs/z/Shared.spec`, cursor offset +10 in `@spec.AlphaSpec.R1`, and expects `specs/a/Shared.spec` line 18, columns 5–7 (VS Code zero-based range: line 17, characters 4–6).
- Unchanged diagnostics times opening a second, unchanged invalid Spec until the same source-range diagnostic state is visible through `languages.getDiagnostics` (1 ms polling). Edit-to-diagnostic timing starts before `workspace.applyEdit` and stops on the diagnostic-clear publication event.
- The temporary diagnostic root has its own `spec.index` under `test/fixtures`, a directory pruned from the fixture daemon's repository inventory. It is removed with awaited teardown. The checked-in fixture's `spec.index` and source buffers remain untouched; exact hover and definition signatures are rechecked after the scratch edit/clear.
- This run began after confirming no related Extension Host/specd child remained; prior contaminated PIDs were verified against this worktree and terminated. Host invocations are awaited sequentially. The adapter sync trace is disabled by default; this benchmark does not opt in, so the candidate records no per-provider trace entries. The intermediate trace-instrumented data remains preserved separately. Per-run OS/page cache is not reset. Two warmups reduce first-use effects; VS Code installation files and common OS file cache remain warm. Candidate and baseline bundles are prebuilt before timing; bundle builds and checkout are excluded.
- A preliminary attempt on intermediate candidate a1f6dba completed four warmup Host runs, then failed before the first measured sample because macOS rejected an overlong VS Code IPC socket path. It contributed zero measured pairs. Final candidate 4540a95 was freshly built and measured separately with a shorter unique user-data path, four fresh warmups, and 20 measured pairs.
- The pre-timing process scan found no active vscode-test, Extension Host, or specd-main process. The run cannot control unrelated user-app background load.
- One macOS arm64 machine and one 8-file/465-line fixture were measured. No Windows run, large-repository run, or whole-editor 10× claim is supported.

## Raw artifacts

- [Runner](workflow-vscode-editor-latency-2026-09-30-diagnostics-fastpath.mjs) · [JSON](workflow-vscode-editor-latency-2026-09-30-diagnostics-fastpath.json) · [CSV](workflow-vscode-editor-latency-2026-09-30-diagnostics-fastpath.csv)
- Baseline bundle SHA-256: `67344f1a7a663c4c43378aa2e57048c2161d1ea25aae7cf615ea20ec82762d27` (6 files). Candidate bundle SHA-256: `bca3adf3a415bf223390994d0d791311bdf561291a0748b838963a74d86e8d25` (6 files).
- The baseline bundle was rebuilt from exact `f620f67` in a detached worktree; candidate source is exact `4540a95`. Bundle builds and checkout are excluded from timing.
