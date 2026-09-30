# VS Code editor latency

Run started 2026-09-30, 06:27:19 IST on 2026-09-30.
Prior trial status: `workflow-vscode-editor-latency-2026-09-30-sync-scope-untraced` (superseded: The new candidate includes the owned-child recovery repair at fb7f365; the prior data remains valid only for its recorded source revision 3b8272a.); `workflow-vscode-editor-latency-2026-09-30-recovery` (invalid: The 04:47:50 IST timing overlapped an orphan worktree Extension Host/specd child that started at 03:44 IST; PIDs 36593 and 36661 were verified by command line/cwd and terminated before the clean reruns.); `workflow-vscode-editor-latency-2026-09-30-sync-scope` (invalid: An orphaned worktree Extension Host and specd child were alive during timing; PIDs 36593 and 36661 were verified by command line/cwd and terminated before the clean reruns.); `workflow-vscode-editor-latency-2026-09-30-sync-scope-clean` (superseded: The candidate ran with test-only sync tracing enabled, while the baseline had no matching instrumentation.) Raw JSON/CSV remain preserved separately.

Baseline: `cb8bff519674b67d7eca396279710ace201bd2aa` (`cb8bff5`). Candidate: `fb7f3658fda45ad20368ca69eb53dd188538456c` (`fb7f365`).

Fixture: 8 files, 465 lines; SHA-256 over sorted relative paths and bytes with NUL separators: `89019edb94a0ff6478b5664e3438656c3473512eab47a172675e6ac29c2d46f4`.

## Measured routes

| Route                        | Baseline p50 (ms) | Candidate p50 (ms) | Baseline p90 (ms) | Candidate p90 (ms) | Median paired ratio | Signature parity |
| ---------------------------- | ----------------: | -----------------: | ----------------: | -----------------: | ------------------: | ---------------- |
| coldFirstDiagnostics         |           180.498 |            200.449 |           197.134 |            210.332 |              0.910× | 20/20 pairs      |
| warmHover                    |             8.144 |              0.948 |            11.535 |              1.391 |              8.326× | 20/20 pairs      |
| crossFileDefinition          |             1.075 |              0.611 |             6.265 |              0.944 |              1.650× | 20/20 pairs      |
| unchangedDocumentDiagnostics |             2.051 |              4.590 |             9.221 |              6.430 |              0.434× | 20/20 pairs      |
| editToDiagnosticPublication  |            52.391 |             51.714 |            53.329 |             52.526 |              1.028× | 20/20 pairs      |

Exact parity signatures matched for 20/20 coldFirstDiagnostics, 20/20 warmHover, 20/20 crossFileDefinition, 20/20 unchangedDocumentDiagnostics, 20/20 editToDiagnosticPublication. The two pre-timing smoke samples also matched on all five routes. Diagnostic signatures include the preserved VS Code source label (`code-spec`).

No aggregate editor score is computed. The paired ratio is baseline latency divided by candidate latency for that one route; values below 1.000× mean the candidate was slower in that route.

## Adapter sync work probe

A separate untimed Host regression opened `spec.index`, `specs/a/Shared.spec`, and `specs/z/Shared.spec`, then made one warm hover request. The pre-fix candidate (`57a3015`) attempted four buffer syncs (all three open documents plus the requested source again) and sent zero `editor/open` or `editor/change` notifications. The sync-scope fix (`b391776`) attempts one buffer sync for the requested source and also sends zero buffer-sync notifications. The provider still makes its one `editor/hover` request. This is a call-count probe, not a latency route.

## Method and limits

- VS Code 1.139.1; v24.21.0; darwin/arm64; Apple M4 Pro. Fixture root is fixed to `test/fixtures/vscode/input/repository`.
- Two discarded warmup Host runs per variant (four total), then 20 alternating paired samples. Pair 1 starts baseline-first, pair 2 candidate-first, alternating thereafter. Each sample launches a fresh Extension Development Host with its own short user-data directory.
- Cold first diagnostics starts the timer before extension activation and stops on the first `onDidChangeDiagnostics` publication for the scratch Spec. It includes extension activation and baseline LanguageClient or candidate daemon startup, but excludes VS Code/Electron process launch and window initialization.
- Warm hover and cross-file definition each have one untimed readiness request after diagnostics/edit probes; timing covers the next provider request. The definition route uses `specs/z/Shared.spec`, cursor offset +10 in `@spec.AlphaSpec.R1`, and expects `specs/a/Shared.spec` line 18, columns 5–7 (VS Code zero-based range: line 17, characters 4–6).
- Unchanged diagnostics times opening a second, unchanged invalid Spec until the same source-range diagnostic state is visible through `languages.getDiagnostics` (1 ms polling). Edit-to-diagnostic timing starts before `workspace.applyEdit` and stops on the diagnostic-clear publication event.
- The temporary diagnostic root has its own `spec.index` under `test/fixtures`, a directory pruned from the fixture daemon's repository inventory. It is removed with awaited teardown. The checked-in fixture's `spec.index` and source buffers remain untouched; exact hover and definition signatures are rechecked after the scratch edit/clear.
- This run began after confirming no related Extension Host/specd child remained; prior contaminated PIDs were verified against this worktree and terminated. Host invocations are awaited sequentially. The adapter sync trace is disabled by default; this benchmark does not opt in, so the candidate records no per-provider trace entries. The intermediate trace-instrumented data remains preserved separately. Per-run OS/page cache is not reset. Two warmups reduce first-use effects; VS Code installation files and common OS file cache remain warm. Candidate and baseline bundles are prebuilt before timing; bundle builds and checkout are excluded.
- A pre-existing VS Code LanguageClient server in the primary checkout was observed at the pre-run scan (PID 79934; 0.0% CPU at inspection). It was outside this benchmark workspace and was left untouched. This single-machine run cannot control unrelated user-app background load.
- One macOS arm64 machine and one 8-file/465-line fixture were measured. No Windows run, large-repository run, or whole-editor 10× claim is supported.

## Raw artifacts

- [Runner](workflow-vscode-editor-latency-2026-09-30-ownership-recovery.mjs) · [JSON](workflow-vscode-editor-latency-2026-09-30-ownership-recovery.json) · [CSV](workflow-vscode-editor-latency-2026-09-30-ownership-recovery.csv)
- Baseline bundle SHA-256: `dc5e8886f0aef31d8de7b4470d339832415c65216eec5ec96cc3c20fc626144b` (6 files). Candidate bundle SHA-256: `b9205024aae05b8174f9c3024e19ca6957dede9e74bfec76400c58404d779b61` (6 files).
- The baseline bundle was rebuilt from the exact `cb8bff5` revision in a detached worktree. Its measured dist hash is `dc5e8886f0aef31d8de7b4470d339832415c65216eec5ec96cc3c20fc626144b`; the prior run recorded `d22d7e283b6e2a552586f33b24719e25c60afd25398b525108471352672fdc9b`. This report records the bundle actually measured and leaves the prior hash/data unchanged; the hash difference is unresolved.
