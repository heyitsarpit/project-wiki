# VS Code diagnostics fast path: three-way paired benchmark

Started 2026-09-30T05:14:58.936Z UTC / 2026-09-30, 10:44:58.936 IST; final Host estimated to end 2026-09-30T05:17:22.539Z UTC / 2026-09-30, 10:47:22.539 IST.
Disposition: deferred; adoption gate did not pass. No aggregate editor score or broad speedup claim is computed.

Baseline: `28c6ebe931e8de9af7f4083161183dcee3cb3690` (Git tree object ID `6b46974761fd0cbcdc2fed84130a84dc3ac2410e`). Parent: `4f9e200233699bd05017f46b31cbeaf25645f218` (Git tree object ID `f9f46085d8e7e1a0a478b99044d39320b98a112e`). Candidate: `4f9e200233699bd05017f46b31cbeaf25645f218+git-tree-c66b343ff338b0ef5bf0be2ba7c80e023c17f764` (Git tree object ID `c66b343ff338b0ef5bf0be2ba7c80e023c17f764`).
Candidate provenance: Git tree object ID `c66b343ff338b0ef5bf0be2ba7c80e023c17f764`; its `src/specd-editor.ts` and `src/test/specd-rpc-transport.test.ts` blobs match the preserved candidate worktree byte-for-byte. Their file SHA-256 values are `3e93ff9b62fc1396444ad5e1ea7035dd6b93f5b6e19498ed49070929a6228344` and `ad7405201317536cfa1b2b49c8d16d130acfd4d3072018effb1b8bbe0200158b`, respectively.
Candidate extension bundle SHA-256 `1a5d96092d8530e19c771c791ad0e4b80f2e510cde7e58095c1e1ca71c669a3a` (29 files).

Fixture: 8 files, 465 lines; path-and-bytes SHA-256: `89019edb94a0ff6478b5664e3438656c3473512eab47a172675e6ac29c2d46f4`.

## Route measurements

| Route | Baseline p50 / p95 (ms) | Parent p50 / p95 (ms) | Candidate p50 / p95 (ms) | Candidate speedup vs baseline / parent | Exact paired parity |
| --- | ---: | ---: | ---: | ---: | --- |
| coldFirstDiagnostics | 184.211 / 207.227 | 198.822 / 210.354 | 206.357 / 222.389 | 0.895× / 0.951× | 20/20 groups |
| warmHover | 6.501 / 15.118 | 0.914 / 1.741 | 0.926 / 1.487 | 6.452× / 0.989× | 20/20 groups |
| crossFileDefinition | 0.892 / 4.675 | 0.607 / 2.334 | 0.622 / 0.786 | 1.436× / 0.961× | 20/20 groups |
| unchangedDocumentDiagnostics | 2.209 / 18.802 | 5.586 / 18.581 | 4.615 / 25.374 | 0.451× / 1.068× | 20/20 groups |
| editToDiagnosticPublication | 52.668 / 53.264 | 50.832 / 52.441 | 51.945 / 52.642 | 1.022× / 1.000× | 20/20 groups |

Unchanged-document diagnostics gate: candidate p50 4.615 ms (target ≤ 2.53 ms); candidate p95 25.374 ms (limit ≤ 6.698 ms and parent p95 18.581 ms); paired speedup vs current parent 1.068× (target ≥ 1.900×). Gate failed.
Exact route signatures matched in 20/20 coldFirstDiagnostics, 20/20 warmHover, 20/20 crossFileDefinition, 20/20 unchangedDocumentDiagnostics, 20/20 editToDiagnosticPublication; all three smoke samples also matched on all five routes. Diagnostic signatures include VS Code source label `code-spec`.

## Method and limits

- VS Code 1.139.1; Node v24.21.0; darwin/arm64; Apple M4 Pro. One 8-file/465-line fixture on one machine.
- 2 discarded warmups per variant; 20 measured triads. Orders rotate across all six permutations, with residual triads distributed to balance position. Each sample launches a fresh Extension Development Host with its own short user-data directory.
- Each route uses the existing VS Code cumulative benchmark harness. Cold first diagnostics includes extension activation and language service startup but excludes VS Code/Electron process launch and window initialization. Other route boundaries are unchanged from the cumulative runner.
- Baseline, parent, and candidate extension bundles were prebuilt before timing from the recorded exact source snapshots. Build and checkout time are excluded. Runs are sequential; OS/page cache is not reset, and unrelated machine load cannot be controlled.
- This result does not establish behavior on Windows, large repositories, or other fixture shapes. It makes no claim about aggregate editor latency.

## Raw artifacts

- [Runner](workflow-vscode-editor-latency-2026-09-30-diagnostics-fastpath-next.mjs) · [JSON](workflow-vscode-editor-latency-diagnostics-fastpath-next-2026-09-30.json) · [CSV](workflow-vscode-editor-latency-diagnostics-fastpath-next-2026-09-30.csv) · [Raw Extension Host outputs](workflow-vscode-editor-latency-diagnostics-fastpath-next-2026-09-30-raw-host-samples/)
- baseline bundle: SHA-256 `709a01833377235fb0a12d17822c16732065d6d9d8ae99f2154e3b99ba3fa952` (29 files).
- parent bundle: SHA-256 `16c46f631e19fe94bc3019ab153df607bfc2ac457b23980a181e3ddbd7e4bdc1` (29 files).
- candidate bundle: SHA-256 `1a5d96092d8530e19c771c791ad0e4b80f2e510cde7e58095c1e1ca71c669a3a` (29 files).
