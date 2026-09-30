# Bun packaging benchmark — current source (2026-09-30)

## Recommendation

Defer Bun runtime adoption: at least one Bun route failed exit/stdout/stderr parity. The refs smoke result is recorded in JSON (exit 1; stderr SHA-256 54556b36011a2688123d52c0360b2b6a6807d44e1d7ea1bbae0e134fcd488fe5).

## Measurements

Timing start: 2026-09-30 08:40:16 IST; source commit: `8952b6ba97a61c3d3ff8a1955fe250d7cc9ac36f`; fixture: `/var/folders/wk/8mfcwq6565j1ldx8ghpclqrh0000gn/T/workflow-cli-bun-fixture-oVHqzr` (69 files, SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`).

| Route | Node | Bun run | Compile | Bytecode | Bytecode order | JIT policy 2 |
|---|---:|---:|---:|---:|---:|---:|
| --help | 20.2305 ms | 11.165 ms (1.812x) | 25.475 ms (0.7941x) | n/a (build/profile unavailable: signal:SIGABRT) | n/a (build/profile unavailable: blocked: --compile --bytecode build failed) | 25.489 ms (0.7937x) |
| query list task --status open --json | 262.894 ms | 181.097 ms (1.4517x) | n/a (smoke parity: no; exit 1) | n/a (build/profile unavailable: signal:SIGABRT) | n/a (build/profile unavailable: blocked: --compile --bytecode build failed) | n/a (smoke parity: no; exit 1) |
| check --json (no-daemon specd fallback) | 254.4105 ms | 174.1685 ms (1.4607x) | n/a (smoke parity: no; exit 1) | n/a (build/profile unavailable: signal:SIGABRT) | n/a (build/profile unavailable: blocked: --compile --bytecode build failed) | n/a (smoke parity: no; exit 1) |
| repair migrate spec-refs --dry-run --json | 273.58 ms | n/a (smoke parity: no; exit 1) | n/a (smoke parity: no; exit 1) | n/a (build/profile unavailable: signal:SIGABRT) | n/a (build/profile unavailable: blocked: --compile --bytecode build failed) | n/a (smoke parity: no; exit 1) |

Speedup appears only when all 30 timed invocations match the corresponding Node output exactly by exit code, stdout hash, and stderr hash. Mismatched or unavailable routes have no timing samples. Raw JSON stores smoke outputs, build logs, profiles, and each timed invocation; CSV stores per-route summaries.

## Method and environment

- Node `v24.21.0`; Bun `1.4.2` (`1.4.2+744846f84`); Nub `v0.7.5`.
- 15.7.9 (darwin arm64), Apple M4 Pro, 12 logical CPUs.
- Locked runtime dependencies: Effect `4.0.0-rc.112`, Langium `4.4.0`, and native `fs-ext` `2.1.1`. Node reports module ABI `137`; Bun reports Node compatibility ABI `147`. Refs parity and the native addon's loader error determine whether Bun can use this dependency here.
- Bun's official docs list platform-specific macOS, Linux, and Windows binaries. This run executes only macOS 15.7.9 arm64; supported Bun targets do not establish cross-platform compatibility of this CLI or `fs-ext`.
- Packed CLI entry SHA-256 `b4777e02e73010e780be1ed0c02639b45a81fac65cef13edadb92bf8f63e7a91`; packed tree SHA-256 `6ade64800f38c0e6976a14555daace237ae0f281f1dfc264c289599649747fe3` (2 files). Source paths were pinned to `8952b6ba97a61c3d3ff8a1955fe250d7cc9ac36f`.
- 30 fresh-process samples and 2 unrecorded warmups for each route/mode whose smoke output had exact parity. Variants were deterministically shuffled within each route/sample block. Median is the arithmetic mean of the middle pair for even N; p95 is nearest rank `ceil(0.95*N)`. Timings include process startup and exit.
- Workloads: `--help`; `query list task --status open --json`; `check --json` with no daemon (specd connection attempt then local fallback); `repair migrate spec-refs --dry-run --json`. All repository routes use the same immutable 69-file fixture. Refs is a dry run.
- The fixture stayed unchanged, but OS page cache is shared. This measures fresh processes, not cold disk cache. No cross-platform or release-build measurement is implied.

## Variant compatibility

| Build variant | Result | Size |
|---|---|---:|
| `bun-compile` | 0 | 64356978 bytes |
| `bun-compile-jit-policy-2` | 0 | 64356978 bytes |
| `bun-compile-bytecode` | signal:SIGABRT | not produced |
| `bun-compile-bytecode-order-profile` | blocked: --compile --bytecode build failed | not produced |

Bun bytecode-order profiling follows Bun's documented sequence: build bytecode, run each benchmark route with `BUN_BYTECODE_ORDER_OUT`, then rebuild with the resulting profiles. If the bytecode build fails, profiling and the ordered build are marked blocked; no profile or timing samples are invented.

## Reproduction

The runner pins runtime source paths to `8952b6ba97a61c3d3ff8a1955fe250d7cc9ac36f` and extracts the committed fixture archive by default, verifying its content hash before smoke checks and timing.

```sh
nub install
nub run prepack
node benchmarks/cli/workflow-cli-bun-packaging-2026-09-30-current.mjs
```

The report, JSON, and CSV are written beside the runner. The fixture archive SHA-256 is `04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef`.

`WORKFLOW_BUN_SAMPLES` may raise the sample count (minimum 20); `WORKFLOW_BUN_WARMUPS` controls warmups. Build binaries and profiles are written only beneath ignored `dist/bun-packaging-benchmark/`.

## Sources

- Bun runtime and direct TypeScript/JavaScript execution: [Bun Runtime](https://bun.sh/docs/runtime).
- Bun standalone compile, bytecode-order profile workflow, and JIT policy: [Bun Executables](https://bun.sh/docs/bundler/executables).
- Bun installation and supported platform matrix: [Bun Installation](https://bun.sh/docs/installation).
- `fs-ext` 2.1.1 native locking API: [fs-ext package](https://www.npmjs.com/package/fs-ext?activeTab=code).
- Version pin: [Bun v1.4.2 release](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.2).
