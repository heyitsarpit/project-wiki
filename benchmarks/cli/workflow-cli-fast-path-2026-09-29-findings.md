# Workflow CLI startup profile

Measured 30 fresh-process samples per case and revision, with 1 warmup per case and revision. Runtime: Node v24.21.0 on darwin/arm64 (Apple M4 Pro). Shared cwd: `/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec`.

Before: `dff0a034b61acb49cc9e6fa2496dc4985749075e` using entry `/Users/arpit/Developer/spec/dist/workflow-cli/workflow-cli.mjs` (SHA-256 `7a03075b8bc00365a964fa0803f648828cd5197c0fbfbb3842ff34a475e8c03d`). After: `dff0a034b61acb49cc9e6fa2496dc4985749075e` using entry `/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec/dist/workflow-cli/workflow-cli-bootstrap.mjs` (SHA-256 `101829a23a7078406c37b11b58c08ee84e2ae2ca604767de08838f0444386e02`).
The JSON records each checkout revision, tracked changes, entry path, and SHA-256. Canonical artifact hash and formatter-marker checks run only when the selected entry is the checkout's canonical `dist/workflow-cli/workflow-cli.mjs`; custom entry overrides remain supported.

Each sample launched a new Node process; the Node executable, cwd, environment, stdio mode, warmup count, and case order were held constant. Before/after order alternated within each case by sample index. This measures process-cold startup with filesystem page cache warm after initial samples, not an OS cache-cold launch. P95 uses nearest-rank (sample 29 of 30). Values show median / p95 wall time.

| Case | dff0a03 / workflow-cli.mjs median / p95 | dff0a03 / workflow-cli-bootstrap.mjs median / p95 | Speedup | In-process first / warm call, median / p95 |
|---|---:|---:|---:|---:|
| Node empty process | 17.832 ms / 20.887 ms | 17.337 ms / 18.767 ms | 1.03× | — |
| Effect root import | 93.281 ms / 97.559 ms | 93.803 ms / 98.832 ms | 0.99× | — |
| Packed CLI import only | 147.387 ms / 150.147 ms | 19.835 ms / 20.936 ms | 7.43× | — |
| In-process runWorkflowCli --version | 151.406 ms / 155.040 ms | 152.839 ms / 155.196 ms | 0.99× | 3.996 ms / 4.193 ms; 0.719 ms / 0.789 ms → 128.662 ms / 130.677 ms; 0.760 ms / 0.886 ms |
| Packaged CLI --version | 150.920 ms / 154.464 ms | 20.790 ms / 22.223 ms | 7.26× | — |
| Packaged CLI --help | 150.772 ms / 155.082 ms | 20.393 ms / 21.591 ms | 7.39× | — |

## What the measurements isolate

- Node process launch and exit: 17.337 ms median for an empty process. This is the measured floor for a fresh process with the same runtime and invocation model, not pure application work.
- Effect root import: 93.803 ms total, approximately 76.466 ms above the empty process.
- The bootstrap packed entry imports in 19.835 ms median, 2.498 ms above empty-process startup. The baseline packed entry takes 147.387 ms.
- In the in-process API case, the first call takes 128.662 ms median from the bootstrap because it performs the lazy Effect and command-graph import. The second call takes 0.760 ms with that graph cached. The baseline imports the command graph before timing the API call, so only the warm-call durations are directly comparable.
- Fresh-process 10× target for --version: 15.092 ms (one tenth of the baseline 150.920 ms median). The measured empty-process median is 17.337 ms, so the same Node launch model caps fresh-process speedup near 8.70×; the measured result is below 10×. A resident process or batch protocol can amortize startup; comparing baseline cold startup with the 0.760 ms warm API call suggests an approximately 198.7× ratio before protocol overhead.

The stage deltas are differences between separately launched cases; they estimate cumulative startup slices rather than instrumented spans. The packed entry is already built JavaScript, so this measures runtime parsing/evaluation and import work, not build-time TypeScript transformation.

## Output parity

- `in-process-version`: byte-equivalent
- `packaged-version`: byte-equivalent
- `packaged-help`: byte-equivalent

Packaged version capture: `"workflow v0.1.0\n"`. Packaged help: 756 bytes; SHA-256 `55b6ba26f71da858df339879663c3a113ae649acd1bcb5946c56cce535ba1345`.
The JSON artifact stores the captured help/version stdout and stderr once per revision/case, plus status and byte/hash evidence for every sample.

## Reproduction

```sh
node scripts/bench/cli/profile-workflow-cli-startup.mjs --before-root '/Users/arpit/Developer/spec' --before-revision 'dff0a03' --before-entry '/Users/arpit/Developer/spec/dist/workflow-cli/workflow-cli.mjs' --after-root '/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec' --after-revision 'dff0a03' --after-entry '/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec/dist/workflow-cli/workflow-cli-bootstrap.mjs' --cwd '/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec' --samples 30 --warmups 1 --output '/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec/benchmarks/cli/workflow-cli-fast-path-2026-09-29.json' --findings '/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec/benchmarks/cli/workflow-cli-fast-path-2026-09-29-findings.md'
```
