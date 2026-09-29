# Bun packaging benchmark — 2026-09-29

## Recommendation

Defer Bun adoption for the current CLI package. Bun 1.4.2 can run the packed CLI for `--help`, the status-filtered task list, and `check` with exact output parity, but `repair migrate spec-refs --dry-run` fails while loading the native `fs-ext` dependency because its Node ABI 137 binary is incompatible with Bun ABI 147. Standalone compiled builds also fail operational routes because the app manually resolves `package.json` from `import.meta.url` and the compiled executable resolves that path to `/package.json`. The bytecode build panics on this CLI before producing an executable or a bytecode-order profile. These are compatibility blockers; timing rows without full parity are not speedup claims.

## Measurements

Run start: 2026-09-29 19:25:06 IST; source commit: `69ed899`; workload root: `/var/folders/wk/8mfcwq6565j1ldx8ghpclqrh0000gn/T/workflow-cli-bun-fixture-aKyDnO` (69 files, SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`).

| Route | Exact workload | Node median | Bun run median | Bun run raw Nx | Compile median | Compile raw Nx | JIT policy 2 median | JIT policy 2 raw Nx |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| help | --help | 21.4375 ms | 11.613 ms | 1.846x | 26.368 ms | 0.813x | 26.5205 ms | 0.8083x |
| status | query list task --status open --json | 284.857 ms | 188.507 ms | 1.5111x | 38.645 ms | n/a | 38.358 ms | n/a |
| check | check --json | 278.9115 ms | 184.2845 ms | 1.5135x | 39.465 ms | n/a | 39.0515 ms | n/a |
| refs | repair migrate spec-refs --dry-run --json | 297.3495 ms | 89.5005 ms | n/a | 39.023 ms | n/a | 38.2095 ms | n/a |

Only raw Nx values with complete exit/stdout/stderr parity are reported. Raw data also records failed-route latencies, stderr, output hashes, p95, min/max, and each fresh-process sample.

## Method and environment

- Node `v24.21.0`; Bun `1.4.2` (`1.4.2+744846f84`); Nub `v0.7.5`.
- 15.7.9 (darwin arm64), Apple M4 Pro, 12 logical CPUs.
- Declared runtime dependencies exercised by the packed CLI include Effect `4.0.0-rc.112` and Langium `4.4.0`; both completed the parity-matched help, status-list, and check routes. Native `fs-ext` `2.1.1` is ABI-incompatible in the Bun refs route: built for Node module ABI 137, while this Bun requires ABI 147.
- Bun documents macOS x64/arm64, Linux x64/arm64 (glibc and musl), and Windows x64/arm64 targets. Only macOS 15.7.9 arm64 was executed here; Bun's platform list does not establish that this CLI's dependencies work on the other targets.
- Packed Node CLI at `dist/workflow-cli/workflow-cli-bootstrap.mjs`; entry SHA-256 `7b205b3dcb486fcc560f43aa5627eb819664774b910b9ce56d8938d2a334aef3`; packed tree SHA-256 `77d54b6003944af31fc1e68725c17d6c23c73ee7c2958831069767a2c72ca3e6` (2 files). Source commit was pinned at `69ed8990201c7c114340522f75515a1e188c721f`.
- 30 fresh-process attempts per route for every variant that built; 2 unrecorded warmups per route/variant. Variant launch order was deterministically shuffled within each route/sample block. Median is the arithmetic mean of the middle pair for even N; p95 is nearest rank `ceil(0.95*N)`. Timings include process startup and exit.
- The status workload maps to `workflow query list task --status open --json`; the refs workload maps to `workflow repair migrate spec-refs --dry-run --json`. This pinned CLI has no top-level `status` or `refs` subcommands; raw probes record the unknown-command responses.
- The checked fixture was read-only and unchanged across the run. The refs route is a dry run. OS page cache is shared; this measures fresh processes, not cold disk cache. No cross-platform CLI or release-build measurement is implied.

## Variant compatibility

| Variant | Build result | Parity result / limitation |
|---|---|---|
| Node packed CLI | Available | Baseline. |
| `bun <packed-entry>` | Available | Exact parity for help, status-filtered list, and check; refs route loads `fs-ext`, which fails with Node ABI 137 vs Bun ABI 147. |
| `bun build --compile` | Builds | Help works; operational routes fail opening `/package.json` because current CLI version lookup manually walks from `import.meta.url`. |
| `--compile-jit-policy=2` | Builds | Same package metadata failure on operational routes; benchmarked help only. |
| `--compile --bytecode` | Build panics | Bun 1.4.2 reports an index-out-of-bounds panic on this CLI; no binary or profile produced. |
| `--bytecode-order=<profile>` | Blocked by bytecode prerequisite | Same project build panic; bytecode order profiles require bytecode and no profile could be collected. |

## Reproduction

The runner pins the runtime source paths to `69ed8990201c7c114340522f75515a1e188c721f` while allowing the benchmark report/artifacts to live in a later commit. It extracts the committed 69-file fixture archive by default and verifies its content hash before timing.

```sh
nub install
nub run prepack
node benchmarks/cli/workflow-cli-bun-packaging-2026-09-29.mjs
```

For a replay after later source changes, provide a clean checkout at the pinned source commit as the first argument: `node benchmarks/cli/workflow-cli-bun-packaging-2026-09-29.mjs /path/to/checkout-at-69ed899`. The fixture archive SHA-256 is `04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef`.

`WORKFLOW_BUN_SAMPLES` may raise the sample count (minimum 20); `WORKFLOW_BUN_WARMUPS` controls warmups. Build binaries are written only beneath ignored `dist/bun-packaging-benchmark/`.

## Sources

- Bun runtime and direct TypeScript/JavaScript execution: [Bun Runtime](https://bun.sh/docs/runtime).
- Bun standalone compile and bytecode: [Bun Executables](https://bun.sh/docs/bundler/executables).
- Bun installation and supported platform matrix: [Bun Installation](https://bun.sh/docs/installation).
- Version pin: [Bun v1.4.2 release](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.2).
