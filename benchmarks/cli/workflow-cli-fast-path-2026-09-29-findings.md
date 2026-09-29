# Workflow CLI startup profile

Measured 30 fresh-process samples per case and revision, with 1 warmup per case and revision. Runtime: Node v24.21.0 on darwin/arm64 (Apple M4 Pro). Shared cwd: `/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec`.

Before: `dff0a034b61acb49cc9e6fa2496dc4985749075e` using entry `/Users/arpit/Developer/spec/dist/workflow-cli/workflow-cli.mjs` (SHA-256 `7a03075b8bc00365a964fa0803f648828cd5197c0fbfbb3842ff34a475e8c03d`). After: `170d1302775f7e02707c2393e3204200ef6e1570` using entry `/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec/dist/workflow-cli/workflow-cli-bootstrap.mjs` (SHA-256 `12ff6fe09ce23a2ae202f2bf71c3d082ab56bf49f6dee8aad01d57510d9175d5`).
The JSON records each checkout revision, tracked changes, entry path, and SHA-256. Each default entry comes from that checkout's `package.json` `bin.workflow`. Revision-pinned artifact hash and formatter-marker checks run only when the selected entry matches both the checkout's package bin and the expected revision's package bin; custom entry overrides remain supported.

Each sample launched a new Node process; the Node executable, cwd, environment, stdio mode, warmup count, and case order were held constant. Before/after order alternated within each case by sample index. This measures process-cold startup with filesystem page cache warm after initial samples, not an OS cache-cold launch. P95 uses nearest-rank (sample 29 of 30). Values show median / p95 wall time.

| Case | dff0a03 / workflow-cli.mjs median / p95 | 170d130 / workflow-cli-bootstrap.mjs median / p95 | Speedup | In-process first / warm call, median / p95 |
|---|---:|---:|---:|---:|
| Node empty process | 18.361 ms / 20.256 ms | 17.960 ms / 19.913 ms | 1.02× | — |
| Effect root import | 95.817 ms / 103.184 ms | 95.398 ms / 99.565 ms | 1.00× | — |
| Packed CLI import only | 150.672 ms / 153.084 ms | 20.266 ms / 23.707 ms | 7.43× | — |
| In-process runWorkflowCli --version | 155.860 ms / 158.191 ms | 156.438 ms / 158.927 ms | 1.00× | 4.136 ms / 4.229 ms; 0.727 ms / 0.769 ms → 132.040 ms / 134.166 ms; 0.769 ms / 0.798 ms |
| Packaged CLI --version | 154.681 ms / 161.779 ms | 21.228 ms / 23.437 ms | 7.29× | — |
| Packaged CLI --help | 154.190 ms / 162.910 ms | 21.403 ms / 23.107 ms | 7.20× | — |

## What the measurements isolate

- Node process launch and exit: 17.960 ms median for an empty process. This is the measured floor for a fresh process with the same runtime and invocation model, not pure application work.
- Effect root import: 95.398 ms total, approximately 77.438 ms above the empty process.
- The bootstrap packed entry imports in 20.266 ms median, 2.305 ms above empty-process startup. The baseline packed entry takes 150.672 ms.
- In the in-process API case, the first call takes 132.040 ms median from the bootstrap because it performs the lazy Effect and command-graph import. The second call takes 0.769 ms with that graph cached. The baseline imports the command graph before timing the API call, so only the warm-call durations are directly comparable.
- Fresh-process 10× target for --version: 15.468 ms (one tenth of the baseline 154.681 ms median). The measured empty-process median is 17.960 ms, so the same Node launch model caps fresh-process speedup near 8.61×; the measured result is below 10×. A resident process or batch protocol can amortize startup; comparing baseline cold startup with the 0.769 ms warm API call suggests an approximately 201.0× ratio before protocol overhead.

The stage deltas are differences between separately launched cases; they estimate cumulative startup slices rather than instrumented spans. The packed entry is already built JavaScript, so this measures runtime parsing/evaluation and import work, not build-time TypeScript transformation.

## Output parity

- `in-process-version`: byte-equivalent
- `packaged-version`: byte-equivalent
- `packaged-help`: byte-equivalent

Packaged version capture: `"workflow v0.1.0\n"`. Packaged help: 756 bytes; SHA-256 `55b6ba26f71da858df339879663c3a113ae649acd1bcb5946c56cce535ba1345`.
The JSON artifact stores the captured help/version stdout and stderr once per revision/case, plus status and byte/hash evidence for every sample.

## Reproduction

```sh
node scripts/bench/cli/profile-workflow-cli-startup.mjs --before-root '/Users/arpit/Developer/spec' --before-revision 'dff0a03' --after-root '/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec' --after-revision '170d130' --cwd '/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec' --samples 30 --warmups 1 --output '/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec/benchmarks/cli/workflow-cli-fast-path-2026-09-29.json' --findings '/Users/arpit/.codex/worktrees/cli-startup-fast-path/spec/benchmarks/cli/workflow-cli-fast-path-2026-09-29-findings.md'
```
