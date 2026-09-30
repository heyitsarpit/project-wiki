# Daemon query slice handoff

Next action: independent code review, fresh-build verification, and raw evidence audit; do not merge.

- Worktree `/private/tmp/spec-performance-daemon-query`; branch `codex/performance-daemon-query`; exact application parent `889d0f22f3cb2ac79a28fb59ab95c045a97b5196`.
- Source scope: truthful checked-workspace handles after updates; one serialized disk reconciliation and captured version; optional versioned single-query RPC; list/show/next CLI and single stdin reuse with compatible one-shot fallback. No Effect candidate, SQLite, Workers, or batch daemon reuse.
- All nine measured route gates PASS. Representative JSON paired ratios: list1.4742×,show1.6042×,next1.6239×. No aggregate or 10× claim. Exact parity in162triads/486measuredinvocations;actual6/6/6ordering pervariantperroute;54warmups excluded.
- Native parent/candidate prepack/build and123/123 focused tests pass. Original fake-daemon capability-fixture failure reproduced on parent and corrected without weakening protocol. No full global suite or VS Code Host claim.
- Main remains `889d0f2` with existing `.gitignore` and untracked fuzz fixture preserved. No integration.

[Detailed report](report.md), [raw aggregate](results.json), [CSV](samples.csv), [metadata/fingerprints](metadata.json), [plan](plan.md), [self-check](self-check.py), [verification logs](verification/).

## Commands

Formatting repair preserves all 546 original ordered JSON/Decimal values; only
183 JSON representations and the latest ledger row's padding changed. All new
JSON passes native formatting. Whole-repository formatting retains the exact
same 273 parent-inherited failure paths, including historical `performance.md`
formatting. [Proof](formatting-provenance.json), [comparison](formatting-checks.json).

```sh
nub install
nub run prepack
nub run build
node --test dist/test/workflow-workspace.test.js dist/test/specd-rpc-transport.test.js dist/test/workflow-query-protocol.test.js dist/test/repository-query-batch.test.js dist/test/workflow-cli-daemon.test.js dist/test/workflow-cli-query-metadata.test.js dist/test/workflow-cli-startup.test.js dist/test/workflow-cli-builtins.test.js dist/test/workflow-cli.test.js dist/test/specd-editor-cache.test.js
node benchmarks/cli/workflow-specd-cli-query-2026-09-30.mjs
python3 benchmarks/cli/daemon-query-2026-09-30/self-check.py
```
