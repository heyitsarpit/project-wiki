# CLI check with persistent specd benchmark

- Run started (IST): 2026-09-30 01:50:01
- Baseline source commit: c05a10840e897fe0afee586d627de342b24d4f74
- Candidate source commit: c49d2c69f2092d145a47f1f753d1e604cdc9fdae
- Candidate source SHA-256: 6aa9b26c5387f63994220b6a0f9e2f7d4b3ba43ce8d98e9aa1ca431c6872053b
- Fixture: 69-file CLI archive, SHA-256 04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef
- Runtime: Node v24.21.0, darwin arm64; Apple M4 Pro
- Sampling: 2 warmups + 12 measured fresh-process runs per path; median and nearest-rank p95.
- Parity: every candidate fallback and daemon-present run matched baseline exit status, stdout bytes, and stderr bytes exactly.

## Results

- Baseline one-shot check: 262.938 ms median, 266.668 ms p95.
- Candidate with no daemon (full one-shot fallback): 263.396 ms median, 266.557 ms p95; fallback probe delta 0.458 ms (+0.2%).
- Candidate with watched daemon: 168.604 ms median, 171.070 ms p95; change from baseline -94.334 ms (-35.9%).

## Measurement limits

- This measures one `workflow check --json` fresh-process invocation on one local 69-file fixture. It does not measure daemon startup or make claims for query, graph, status, refs, definition, writes, repairs, or imports/exports.
- The fallback delta compares c05a108 one-shot code with the candidate's one-attempt local probe followed by the complete existing one-shot path. Daemon timing includes CLI startup, endpoint discovery, initialize, health, check RPC, and output formatting; it excludes daemon startup/indexing.
- Measurements are local macOS process timings. Windows named-pipe behavior and other machines were not measured.

## Reproduction

Run `nub run build` then `node benchmarks/cli/workflow-specd-cli-check-2026-09-30.mjs` from the repository root. The runner builds c05a108 in a temporary directory, extracts the fixed fixture, starts a production watching daemon for daemon-present samples, verifies exact output parity, and writes JSON, CSV, and this report. Its source SHA-256 covers the implementation, parity tests, docs, and runner files listed in the JSON.
