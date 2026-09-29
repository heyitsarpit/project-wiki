# Proposed repository snapshot reuse — 2026-09-29

## Scope and provenance

Paired `repair format --write` runs compare the proposed-snapshot checked-discovery reuse path with a cold candidate check. Both used the same compiled checkout, CLI entry, fixture, route order, and fresh write-fixture copies. The cold run temporarily made the compiled proposal-check helper delegate to `checkRepositoryWithSourceSnapshot`; the compiled file was restored immediately after the cold run.

- Base revision: `63bc1a5a293424310526b0a70b69380140bcc166`
- Worktree source diff SHA-256: `38bb186584ee15cb4ebb9686b3f107dd7cb985c5fa5df23643aa78f485e5c7fd`
- Fixture: 69 files, 25,746 lines, SHA-256 `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33`
- Runtime: Node v24.21.0, macOS 24.6.0, Apple M4 Pro, arm64
- Protocol: 2 warmups and 20 measured samples per route; sequential routes, one fresh Node process per sample; copying the write fixture is outside the timer. Median is the arithmetic mean of the middle pair for even sample counts; p95 uses nearest rank.

## Results

| Write route                         |     Cold median / p95 |    Reuse median / p95 |  Median reduction | Exit and output                                                                                      |
| ----------------------------------- | --------------------: | --------------------: | ----------------: | ---------------------------------------------------------------------------------------------------- |
| Full repository                     | 678.9025 / 736.480 ms | 622.8695 / 637.855 ms |  8.3% (56.033 ms) | exit 0; 866 stdout bytes; SHA-256 `2cc105a18b8f4fe5f8dd3e67f24027c5405b4b7f13f5c2fbdf4e800f7c48a183` |
| Targeted `specs/BenchSpec000A.spec` | 438.7410 / 470.619 ms | 343.2205 / 347.011 ms | 21.8% (95.521 ms) | exit 0; 90 stdout bytes; SHA-256 `2f314bdce6101d3708a45affc83ec910c6f61171fd64b89faea8b84c8ea7b1c1`  |

Both variants produced identical exit codes, stdout byte counts and hashes, and empty stderr for all four measured routes, including the check routes. Detailed per-sample data and command argv are in [cold.json](workflow-proposed-snapshot-reuse-2026-09-29-cold.json) and [reuse.json](workflow-proposed-snapshot-reuse-2026-09-29-reuse.json).

## Limits

This is one fixed 69-file fixture on one machine, not a broad repository-size study. Process startup is included; write-fixture copying is excluded. The cold comparison bypasses only proposed-discovery reuse in the compiled helper, but it is still a single paired run with no randomized route order. The result supports a measured 21.8% median reduction for the targeted write and 8.3% for this full write; it does not support a 10× claim.
