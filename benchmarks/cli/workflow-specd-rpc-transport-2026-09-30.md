# Persistent specd RPC transport benchmark

- Run started (IST): 2026-09-30 01:05:47
- Source commit: 663ba07f951014861933103e5c9098f217108b5d
- Source SHA-256: 9db94fc4153a1a9522c63cfdcb7c52cc53f9f416a2ca399f099669390b333820
- Fixture: 69-file CLI benchmark archive, SHA-256 04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef
- Runtime: Node v24.21.0, darwin arm64; Apple M4 Pro
- Sampling: 2 warmup + 10 measured process runs; each measured run has 10 warm RPC samples per method; medians and nearest-rank p95.
- Parity: every measured run matched complete check, references, graph, definition, status, one-file update, 100-file update, and post-restart check results. Process restart used a new daemon PID.

## Results

- Daemon process start plus initial index: 252.539 ms median, 261.567 ms p95.
- **Warm check RPC:** 0.021 ms median, 0.060 ms p95.
- **Warm references RPC:** 1.828 ms median, 6.807 ms p95.
- **Warm graph RPC:** 1.103 ms median, 3.256 ms p95.
- **Warm definition RPC:** 0.286 ms median, 0.569 ms p95.
- **Warm status RPC:** 0.051 ms median, 0.090 ms p95.
- **Warm health RPC:** 0.048 ms median, 0.076 ms p95.
- One-file update notification plus health barrier: 7.787 ms median; paired current full check 65.196 ms.
- 100-file update notification plus health barrier: 28.747 ms median; paired current full check 66.304 ms.
- Process restart/reconnect plus post-restart health/check/parity validation sequence: 349.459 ms median, 354.315 ms p95.
- Post-index daemon memory from the health RPC: RSS 193.15 MiB; heap 55.05 MiB.

## Measurement limits

- Update timing covers the notification write through a same-connection health response, which serializes behind the file update. Full check timings are a separate current-checker context measurement; they are not a like-for-like speedup denominator. No aggregate speedup is claimed.
- The daemon benchmark uses --no-watch so each measured file update is delivered once through the explicit JSON-RPC notification API. Normal standalone daemon startup watches files.
- The fixture and run are local macOS measurements; Windows named-pipe runtime and ACL behavior were not executed here.
- This is a new daemon transport measurement, not a matched pre-optimization 28c6ebe comparison. Existing history and prior measurements remain unchanged.

## Reproduction

Run nub run build then node benchmarks/cli/workflow-specd-rpc-transport-2026-09-30.mjs from the repository root. The runner writes the JSON, CSV, and Markdown report beside itself. Its source SHA-256 covers the implementation, focused tests, reused definition helpers, and benchmark runner listed in the JSON.
