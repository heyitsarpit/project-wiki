# Workflow CLI stdout hash mismatch findings

**Comparison:** packed CLI entry `28c6ebe` (`9f55948e…a5bf268`) versus `dff0a03` (`7a03075b…e8c03d`), Node `v24.21.0`. Both runs used fixture digest `35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33` and the same 111-route comparison.

## Finding

The comparison has 444 paired samples (one warmup plus three measured samples per route). Exit status, stdout byte count, and stderr hash match for all 444. Stdout SHA-256 matches for 60/444; the other 384 mismatches are concentrated in 96/111 routes, with all four samples different for each affected route. The 15 remaining routes match all four samples.

The mismatch pattern is explained by the benchmark's different per-run scratch paths and generated inputs. Controlled replays using the same fixture root and matching request/arguments found exact before/after stdout and stderr equality for every captured route. Alternate-root controls normalized to identical output except where absolute paths are intentionally part of the output. No semantic result or ordering change was observed in these replays.

| Affected route class | Routes | Classification                                                                                                                                                                       |
| -------------------- | -----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Check                |      4 | JSON result contains the per-run absolute repository `root`.                                                                                                                         |
| Query                |     28 | JSON result contains `root`; task/list payloads otherwise matched in controlled replays.                                                                                             |
| Repair               |     14 | Workflow JSON results contain `root`; targeted formatter output is path-independent, which is why its argv case is among the exact matches.                                          |
| Write                |     40 | 30 fixed-input edit/link routes vary with `root`; 10 create routes also return IDs generated from timestamp/process data.                                                            |
| Data                 |      6 | 4 import routes include `root` and a generated Spec ID in the imported envelope; protocol export-stdout includes `root`; export-to-file includes absolute `root` and `output` paths. |
| Legacy formatter     |      4 | The legacy formatter prints the absolute target filename, so moving the isolated copy changes stdout. The before/after legacy executable SHA is identical.                           |
| **Total**            | **96** | **384 sample-level stdout hash mismatches.**                                                                                                                                         |

The benchmark creates unique temporary repository copies on each run. Its create-route IDs come from `generatedIds()` (`Date.now()` and `process.pid`), and data-import input is extended with a Spec whose ID is generated the same way (`addImportSpec()` in `scripts/bench/cli/measure-workflow-cli.mjs`). The original import inputs had equal byte counts but different content hashes:

- argv import: 1,289,641 bytes; before `074983dac862b92e0e657d1e0bd6a4ed88680988604eb086edb232d508366168`, after `6a27e13c9452214590d413e27678c6fa7d7c3769c638078a186827509c3445dd`.
- protocol import: 1,289,879 bytes; before `68cba6990a4613f1426222b0515e3b72a133a213e77050485975c64a52103bdb`, after `8db5e4d9f31c2e67f412da18d57b799dd35d17104fea62cddc89b32dea08c35d`.

The import output difference is therefore an input difference, not evidence of a CLI semantic regression. A replay with a shared import envelope produced byte-identical write output; a shared-envelope dry run also produced byte-identical argv and protocol output. Export-to-file's 310-byte result differs when its scratch output path changes; normalizing both root and output paths makes the replay exact.

## Captured evidence

Compressed captures preserve complete stdout and stderr strings, arguments or protocol input hashes, exit codes, CLI hashes, fixture digest, same-root comparisons, and alternate-root controls:

- [`workflow-cli-stdout-forensics-captures.json.gz`](workflow-cli-stdout-forensics-2026-09-29/workflow-cli-stdout-forensics-captures.json.gz): check-root argv/protocol, query-list argv/protocol, formatter argv/protocol, link-add argv/protocol, legacy `.spec` and `.md` check/write, import-write argv/protocol, and export-stdout.
- [`workflow-cli-generated-route-captures.json.gz`](workflow-cli-stdout-forensics-2026-09-29/workflow-cli-generated-route-captures.json.gz): create-plan/epic/phase/task/spec argv/protocol with fixed IDs and data-export-file argv.
- [`workflow-cli-import-dry-run-captures.json.gz`](workflow-cli-stdout-forensics-2026-09-29/workflow-cli-import-dry-run-captures.json.gz): argv/protocol dry-run using the same 1,289,638-byte envelope, SHA-256 `8e5864550d1f55499f738342405d687fa332a05d08df413a15b3af5bcb7507e5`.

For the fixed-ID create replay, all 10 create routes matched byte-for-byte at the same root. For the representative import-write replay, both argv and protocol output matched byte-for-byte with the shared input. The captured query-list output was 849,392 bytes (argv) and 849,441 bytes (protocol), exact between packed entries at a fixed root. Legacy formatting output was exactly the target path plus `formatting needed` or `formatted`; changing only the clone root changed only that path string.

## Limits

This classifies all 96 affected route IDs using their recorded arguments, input hashes, result shape, and the controlled route replays above. It does not retain/replay the full stdout body for every individual route/sample, so the 77 fixed-input `root` classifications are supported by route-family output contracts and representative root controls rather than 77 separate text diffs. The full raw benchmark records hashes and bounded failure excerpts, not success bodies. No mismatch is attributed to changed CLI semantics based on the available evidence.
