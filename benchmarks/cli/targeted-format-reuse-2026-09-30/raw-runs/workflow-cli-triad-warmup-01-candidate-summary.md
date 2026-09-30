Workflow CLI benchmark: triad-warmup-01-candidate
Status: complete
Fixture: /private/tmp/workflow-cli-cumulative-fixture-20260930
CLI: /Users/arpit/.codex/worktrees/targeted-format-reuse/spec/dist/workflow-cli/workflow-cli-bootstrap.mjs
CLI SHA-256: effb677f64462e7f697e7ae5f6223051a8ad7f229b369837cc5c8fe14ba8fbe6
Legacy CLI: /Users/arpit/.codex/worktrees/targeted-format-reuse/spec/dist/cli.js
Legacy CLI SHA-256: 83b99653400deafd4c422944b62d4db5deb8214f57afa2d071c42fcd33420b88
Revision: ce549c925bfa50658d8dea605ec7b77fb8a42922
Dataset SHA-256: 35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33
Command: `node /Users/arpit/.codex/worktrees/targeted-format-reuse/spec/scripts/bench/cli/measure-workflow-cli-cumulative.mjs --root /private/tmp/workflow-cli-cumulative-fixture-20260930 --output-dir /Users/arpit/.codex/worktrees/targeted-format-reuse/spec/benchmarks/cli/targeted-format-reuse-2026-09-30/raw-runs --repetitions 1 --warmups 0 --timeout-ms 120000 --label triad-warmup-01-candidate`
Runtime: Node v24.21.0 on darwin/arm64
Repetitions: 1; warmups: 0
Timing: includes Node startup and the CLI process; excludes fixture copy, state setup, and action preparation.
P95: nearest-rank; emitted for cases with at least 5 measured samples.
Presentation note: workflow routes use --json; text formatting is outside this operation matrix except for the explicit legacy file routes.
Link relations: parent, blocked-by, derives-from, satisfies, spec-trace (add/remove via argv and stdin JSON protocol).
Coverage omissions:
- --help and --version are argv-only process controls; no repository root or JSON flags are passed.
- Legacy file routes are argv-only and have no stdin JSON protocol.
- data export --output is argv-only; data.export protocol covers stdout export but has no output-path input.
- Human-readable presentation for workflow operations is omitted; workflow action routes run with --json.

Dataset dimensions
-------------------
- files: 69
- artifactFiles: 66
- lines: 25746
- references: 3331
- plans: 9
- epics: 8
- phases: 32
- tasks: 1025
- regularTasks: 1024
- specs: 17
- tombstones: 1
- outcomesInLargePlan: 1024

Action results
--------------
| Case | Family | Route | State | Expected exit | n | Median ms | p95 ms | Expected | Exit 0 |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| repair-format-write-targeted | repair | argv | complete | 0 | 1 | 289.812 | — | 1 | 1 |

Slowest completed routes by median
-----------------------------------
1. repair-format-write-targeted: 289.812 ms (expected exit 0)

Each sample records exit status, output byte counts, and SHA-256 hashes. Only unexpected exits include the first 2 KiB of stdout/stderr. Copy/preparation duration is reported separately and is not part of CLI elapsed time.
