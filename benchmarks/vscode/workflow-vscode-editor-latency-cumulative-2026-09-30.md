# VS Code editor latency

Timed run: started 2026-09-30T04:00:25.613Z UTC / 2026-09-30, 09:30:25 IST; last Host ended 2026-09-30T04:01:58.019Z UTC / 2026-09-30, 09:31:58 IST (estimated from its recorded start time and wall duration).
Disposition: cumulative paired measurements; report route-level ratios only, with no attribution or adoption claim.
This compares the preserved pre-optimization baseline with integrated HEAD. Historical benchmark rows and raw artifacts remain preserved.

Baseline: `28c6ebe931e8de9af7f4083161183dcee3cb3690` (tree `6b46974761fd0cbcdc2fed84130a84dc3ac2410e`). Integrated HEAD: `cb82f73dec4c60f9efd0fd6040b8b7791cb7936f` (tree `f872177301b169b0653670a8f53116273ae527cd`).

Fixture: 8 files, 465 lines; SHA-256 over sorted relative paths and bytes with NUL separators: `89019edb94a0ff6478b5664e3438656c3473512eab47a172675e6ac29c2d46f4`.

## Measured routes

| Route | Baseline p50 (ms) | Candidate p50 (ms) | Baseline p95 (ms) | Candidate p95 (ms) | Median paired ratio | Signature parity |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| coldFirstDiagnostics | 176.791 | 197.145 | 207.381 | 223.576 | 0.941× | 20/20 pairs |
| warmHover | 8.195 | 0.885 | 12.015 | 0.969 | 9.525× | 20/20 pairs |
| crossFileDefinition | 1.220 | 0.608 | 5.655 | 2.425 | 1.703× | 20/20 pairs |
| unchangedDocumentDiagnostics | 2.158 | 4.803 | 12.355 | 6.698 | 0.503× | 20/20 pairs |
| editToDiagnosticPublication | 52.531 | 51.395 | 53.299 | 52.704 | 1.019× | 20/20 pairs |

Exact parity signatures matched for 20/20 coldFirstDiagnostics, 20/20 warmHover, 20/20 crossFileDefinition, 20/20 unchangedDocumentDiagnostics, 20/20 editToDiagnosticPublication. The two pre-timing smoke samples also matched on all five routes. Diagnostic signatures include the preserved VS Code source label (`code-spec`).

No aggregate editor score is computed. The paired ratio is baseline latency divided by candidate latency for that one route; values below 1.000× mean the candidate was slower in that route.

## Method and limits

- VS Code 1.139.1; v24.21.0; darwin/arm64; Apple M4 Pro. Fixture root is fixed to `test/fixtures/vscode/input/repository`.
- Two discarded warmup Host runs per variant (four total), then 20 alternating paired samples. Pair 1 starts baseline-first, pair 2 candidate-first, alternating thereafter. Each sample launches a fresh Extension Development Host with its own short user-data directory.
- Cold first diagnostics starts the timer before extension activation and stops on the first `onDidChangeDiagnostics` publication for the scratch Spec. It includes extension activation and baseline LanguageClient or candidate daemon startup, but excludes VS Code/Electron process launch and window initialization.
- Warm hover and cross-file definition each have one untimed readiness request after diagnostics/edit probes; timing covers the next provider request. The definition route uses `specs/z/Shared.spec`, cursor offset +10 in `@spec.AlphaSpec.R1`, and expects `specs/a/Shared.spec` line 18, columns 5–7 (VS Code zero-based range: line 17, characters 4–6).
- Unchanged diagnostics times opening a second, unchanged invalid Spec until the same source-range diagnostic state is visible through `languages.getDiagnostics` (1 ms polling). Edit-to-diagnostic timing starts before `workspace.applyEdit` and stops on the diagnostic-clear publication event.
- The temporary diagnostic root has its own `spec.index` under `test/fixtures`, a directory pruned from the fixture daemon's repository inventory. It is removed with awaited teardown. The checked-in fixture's `spec.index` and source buffers remain untouched; exact hover and definition signatures are rechecked after the scratch edit/clear.
- This run began after confirming no related Extension Host/specd child remained; Host invocations are awaited sequentially. The adapter sync trace is disabled by default; this benchmark does not opt in, so the candidate records no per-provider trace entries. Per-run OS/page cache is not reset. Two warmups reduce first-use effects; VS Code installation files and common OS file cache remain warm. Candidate and baseline bundles are prebuilt before timing; bundle builds and checkout are excluded.
- No preliminary timing attempt was made for this revision pair. Both bundles and the exact signature-parity smoke preflight completed before timed samples.
- The pre-timing process scan found no active vscode-test, Extension Host, or specd-main process. The run cannot control unrelated user-app background load.
- One macOS arm64 machine and one 8-file/465-line fixture were measured. No Windows run, large-repository run, or whole-editor 10× claim is supported.

## Raw artifacts

- [Runner](workflow-vscode-editor-latency-cumulative-2026-09-30.mjs) · [JSON](workflow-vscode-editor-latency-cumulative-2026-09-30.json) · [CSV](workflow-vscode-editor-latency-cumulative-2026-09-30.csv) · [baseline smoke](cumulative-2026-09-30/smoke/baseline.json) · [integrated HEAD smoke](cumulative-2026-09-30/smoke/integrated-head.json) · [raw Host result files](cumulative-2026-09-30/raw-host-samples/README.md)
- Baseline bundle SHA-256: `dfc713c38bad4e9db6b10bd10eca9b1f0f7a1398e2644355af590e6d742d8fc0` (16 files). Candidate bundle SHA-256: `77276d23aa33ed4209634e147bb6aa66181ce235cdf21536c05524b5dc3c6df3` (16 files).
- The baseline bundle was rebuilt from exact `28c6ebe` in a detached worktree; candidate source is exact `cb82f73`. Bundle builds and checkout are excluded from timing.
