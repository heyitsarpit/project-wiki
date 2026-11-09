# Workflow CLI startup profile

Measured 30 fresh-process samples per case and revision, with 1 warmup per case and revision. Runtime: Node v24.21.0 on darwin/arm64 (Apple M4 Pro). Shared cwd: `/Users/arpit/Developer/spec`.

Before: `28c6ebe931e8de9af7f4083161183dcee3cb3690` using packed entry SHA-256 `9f55948e0636faa2d6b42297a52bbaa2fd77de90f05841acd6928b3c7a5bf268`. After: `dff0a034b61acb49cc9e6fa2496dc4985749075e` using packed entry SHA-256 `7a03075b8bc00365a964fa0803f648828cd5197c0fbfbb3842ff34a475e8c03d`.
The after checkout is `34f10b693326f648b55edda42783d8a745e56f6a`; its only committed change after dff0a03 is the documentation-only performance ledger. The packed entry SHA above is the exact previously recorded dff0a03 artifact.

Each sample launched a new Node process; the Node executable, cwd, environment, stdio mode, warmup count, and case order were held constant. Before/after order alternated within each case by sample index. This measures process-cold startup with filesystem page cache warm after initial samples, not an OS cache-cold launch. P95 uses nearest-rank (sample 29 of 30). Values show median / p95 wall time.

| Case | 28c6ebe median / p95 | dff0a03 median / p95 | Speedup | In-process API duration, median / p95 |
|---|---:|---:|---:|---:|
| Node empty process | 18.772 ms / 19.373 ms | 18.980 ms / 21.319 ms | 0.99× | — |
| Effect root import | 95.743 ms / 100.782 ms | 96.700 ms / 101.586 ms | 0.99× | — |
| Packed CLI import only | 151.423 ms / 158.170 ms | 151.676 ms / 157.371 ms | 1.00× | — |
| In-process runWorkflowCli --version | 156.297 ms / 167.781 ms | 156.169 ms / 162.903 ms | 1.00× | 4.121 ms / 4.524 ms → 4.115 ms / 4.279 ms |
| Packaged CLI --version | 156.724 ms / 160.894 ms | 156.002 ms / 162.238 ms | 1.00× | — |
| Packaged CLI --help | 156.411 ms / 161.477 ms | 155.437 ms / 161.575 ms | 1.01× | — |

## What the measurements isolate

- Node process launch and exit: 18.980 ms median for an empty process. This is the measured floor for a fresh process with the same runtime and invocation model, not pure application work.
- Effect root import: 96.700 ms total, approximately 77.720 ms above the empty process.
- Packed CLI import: 151.676 ms total, approximately 54.976 ms above the Effect root import. This includes packed entry parsing/evaluation and its eager imports.
- Effect command setup plus the --version route: 4.115 ms inside runWorkflowCli after the packed entry has loaded. This measurement does not separate command setup from route dispatch/output. The full packaged command is 156.002 ms median.
- Fresh-process 10× target for --version: 15.600 ms, below the measured 18.980 ms empty-process median. With the same Node process model, application-only optimization is therefore capped near 8.22×. A resident process or batch request protocol can amortize startup; the 4.115 ms API duration gives an approximately 37.9× version-call ratio proxy after import, before protocol overhead.

The stage deltas are differences between separately launched cases; they estimate cumulative startup slices rather than instrumented spans. The packed entry is already built JavaScript, so this measures runtime parsing/evaluation and import work, not build-time TypeScript transformation.

## Output parity

- `in-process-version`: byte-equivalent
- `packaged-version`: byte-equivalent
- `packaged-help`: byte-equivalent

Packaged version capture: `"workflow v0.1.0\n"`. Packaged help: 756 bytes; SHA-256 `55b6ba26f71da858df339879663c3a113ae649acd1bcb5946c56cce535ba1345`.
The JSON artifact stores the captured help/version stdout and stderr once per revision/case, plus status and byte/hash evidence for every sample.

## Reproduction

```sh
node scripts/bench/cli/profile-workflow-cli-startup.mjs --before-root '/Users/arpit/.codex/worktrees/analysis-path/spec' --before-revision 28c6ebe --after-root '/Users/arpit/Developer/spec' --after-revision dff0a03 --cwd '/Users/arpit/Developer/spec' --samples 30 --warmups 1 --output '/Users/arpit/Developer/spec/benchmarks/cli/workflow-cli-startup-2026-09-29.json' --findings '/Users/arpit/Developer/spec/benchmarks/cli/workflow-cli-startup-2026-09-29-findings.md'
```
