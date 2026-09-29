# CLI check with persistent specd benchmark

- Run started (IST): 2026-09-30 02:06:22
- Baseline source commit: c05a10840e897fe0afee586d627de342b24d4f74
- Candidate source commit: ac259b1933eca1a8feffbc6d4c6a19acfc9b5aae
- Candidate source SHA-256: 5503d1e25034df7d47ca720c7d27a26445f6c210b2d28bd61a3d0a3d012b211e
- Fixture: 69-file CLI archive, SHA-256 04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef
- Runtime: Node v24.21.0, darwin arm64; Apple M4 Pro
- Sampling: 2 warmups + 12 measured fresh-process runs per path; median and nearest-rank p95.
- Parity: every candidate fallback and daemon-present run matched baseline exit status, stdout bytes, and stderr bytes exactly.

## Results

- Baseline one-shot check: 257.072 ms median, 263.690 ms p95.
- Candidate with no daemon (full one-shot fallback): 256.971 ms median, 260.910 ms p95; fallback probe delta -0.100 ms (-0.0%).
- Candidate with watched daemon: 170.335 ms median, 174.726 ms p95; change from baseline -86.736 ms (-33.7%).

## Measurement limits

- This measures one `workflow check --json` fresh-process invocation on one local 69-file fixture. It does not measure daemon startup or make claims for query, graph, status, refs, definition, writes, repairs, or imports/exports.
- The fallback delta compares c05a108 one-shot code with the candidate's one-attempt local probe followed by the complete existing one-shot path. Daemon timing includes CLI startup, endpoint discovery, initialize, health, disk reconciliation on the check RPC, and output formatting; it excludes daemon startup/indexing.
- Each daemon-backed check scans the source inventory and reads source contents; unchanged files are not reparsed. The 69-file fixture does not establish scan cost for larger repositories.
- Measurements are local macOS process timings. Windows named-pipe behavior and other machines were not measured.

## Reproduction

Run `nub run build` then `node benchmarks/cli/workflow-specd-cli-check-2026-09-30.mjs` from the repository root. The runner builds c05a108 in a temporary directory, extracts the fixed fixture, starts a production watching daemon for daemon-present samples, verifies exact output parity, and writes JSON, CSV, and this report. Its source SHA-256 covers the implementation, parity tests, docs, and runner files listed in the JSON.
