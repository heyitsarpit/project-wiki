# Project Build Tasks

**Status:** Active, revisable task map. Decisions and concrete syntax examples are in BUILD_PLAN.md and design/.

## References

- BUILD_PLAN.md — settled model and build order.
- design/grammar-and-cli-proposal.md — artifact examples, .spec upgrade, and compact CLI.
- design/grammar/*.ebnf — grammar sketches.
- design/examples/ — proposed artifact examples.
- test/fixtures/input/ and test/fixtures/expected/ — existing paired fixture convention.
- /Users/arpit/Developer/flow-state/package.json — Vite+ development setup reference.

## Execution procedure

**Implementation gate:** T0 is the required docs-only schema checkpoint. Source-code implementation starts only after T0 is reconciled and committed. BUILD_PLAN.md is the semantic contract; syntax spellings and recommended lifecycle encodings in design/ are proposals.

1. Assign each task to one Luna xhigh coding agent in an isolated worktree. Use other Luna xhigh agents for focused research and independent review.
2. Work in vertical TDD slices: add one behavior to an input/expected fixture or CLI scenario, observe it fail, implement the smallest change, then make it pass.
3. Use paired input and expected files for every new canonical artifact format. For CLI scenarios, record command input and expected output/repository state under `test/fixtures/cli/input/` and `test/fixtures/cli/expected/`; use temporary repositories for mutations, migration, index repair, and JSON import/export.
4. Keep each task within its listed file area. Split multi-command tasks at their named TDD slices; each slice is a separate review/commit boundary. Parallelize tasks or slices only when their scopes and prerequisites do not overlap.
5. The coding agent runs the focused check, reviews its own diff, and commits the slice. A separate reviewer checks behavior, scope, and regressions. Delegate fixes to the same coding agent; then rerun review/checks before integrating the commit.
6. Integrate verified commits in dependency order. Keep task.md current and report the exact commit and check results at each checkpoint.

CLI scenario tests assert argv, exit code, stdout, stderr, and exact repository changes. Mutation fixtures cover successful writes plus validation/conflict refusal and dry-run behavior; refused or preview-only operations leave the repository unchanged. Tests should exercise user-facing file and CLI behavior, not private implementation details.

**Deterministic property/fuzz tests:** Add a seeded property/regression before each matching implementation slice and demonstrate it fails before production edits. Cover syntax, multiline/schema diagnostic locations, reference graphs/cycles/readiness/order, CLI argv and paths, lock concurrency, and transaction fault injection. Failures must print their seed and reproducible case; minimize and retain each discovered counterexample under `test/fixtures/fuzz/`. Keep routine checks to a fixed corpus adding at most 10 seconds and add a larger fixed-profile `nub run fuzz` command capped at two minutes.

## Stage 1 — Core grammar and infrastructure

- [x] T0 — Reconcile the accepted artifact, reference, lifecycle, cardinality, and relationship schema across BUILD_PLAN.md and design/. Docs only; no source implementation.
- [x] T1 — Adopt Vite+ for development and checks. Match the local Flow State Vite+ conventions; establish the repository's check and test commands while retaining Langium generation. Keep the eventual published CLI package for Stage 2.
- [x] T1A — Define workflow artifact models and validation over the shared generic line parser. Specify and implement plan, Epic, phase, and task structures from the T0 schema; keep task and phase insertion IDs stable and ordered.
- [x] T1B — Parse and format workflow artifacts. Support four-space nesting, arrays, and multiline content. Add paired fixtures under the existing input/expected convention.
- [x] T1C — Upgrade .spec reference parsing and formatting. Validate qualified local @spec references and local declaration targets, including local test targets in coverage.proven-by; preserve Markdown and path metadata. Parse and preserve top-level DERIVES_FROM arrays without cross-file lookup. The regular reader accepts only the upgraded syntax.
- [x] T2 — Add repository discovery and spec.index repair. Scan candidate .spec files independently of spec.index; prune `.git/`, `node_modules/`, `dist/`, `src/language/generated/`, and `test/fixtures/`, and do not follow symlinked directories. Allow same basenames because paths identify files. Preflight parsing/local-schema validation and duplicate spec IDs, then atomically write sorted POSIX repository-relative paths.
- [x] T2A — Implement cross-file reference validation, graph validation, and queries. Resolve .spec DERIVES_FROM plan/task targets after T2 discovery; enforce cross-file direction, stable-ID uniqueness, hierarchy and cycle rules; calculate readiness, blockers, task/phase/Epic progress, and priority order.
- [x] T2B — Add safe graph mutations and migration. Implement atomic reference/ID updates, task tombstones and cleanup eligibility, phase rename rules, and all-or-nothing migration of unambiguous legacy .spec references.
- [ ] T2C — Harden semantic admission, repository consistency, deterministic output, and transaction guarantees before CLI write routes.
  - **Schema boundary:** Add and exactly pin `effect@4.0.0-rc.112`, matching Flow State's `package.json` and Nub lockfile. Use Effect v4 `Schema` as the sole runtime schema and inferred type source for plans, Epics, phases, tasks, and specs. Keep Langium as the grammar parser/source-span owner; decode each parse projection once and preserve file paths/source locations on schema diagnostics. Keep cross-file graph algorithms as plain functions over admitted models.
  - **Repository service and lock:** Effect owns filesystem/lock coordination. Acquire the repository-scoped lock before discovery/snapshot; hold it through proposed-state construction, full validation, and commit. A queued writer takes a fresh snapshot only after acquiring the lock; state-derived previews use the same rule. Release after success and handled failures; lock acquisition failure leaves files unchanged. Select and test the chosen mechanism's process-termination behavior; do not rely on `finally` cleanup or claim crash-safe release without evidence. Core code composes repository checks and returns structured results; CLI only parses arguments and renders.
  - **Ordering and recovery:** Centralize locale-independent comparison for observable paths, identifiers, diagnostics, cycles, and readiness; preserve natural T/P key order. Caught transaction failures attempt rollback; surface incomplete rollback and preserve recovery material. The transaction has no journal, so process/power loss is not crash-atomic and has no automatic recovery guarantee. Document safe manual inspection/recovery; never silently discard backups or external changes.
  - **Slices:** T2C.1 Effect Schema models/decode diagnostics; T2C.2 lock lifecycle/fresh snapshots; T2C.3 deterministic comparator; T2C.4 extract the shared core check service after the initial T3.2 integration; T2C.5 transaction failure and crash-recovery contract; T2C.6 Effect CLI command tree and argv adapter for the five existing families.
  - **TDD cases:** Paired `.spec` and workflow input/expected fixtures cover nested/multiline Schema failures with exact repository path/source line and single-decode diagnostic mapping. Assert locale-independent path, ID, diagnostic, cycle, and ready-queue order with natural T/P keys. Temporary repositories cover lock acquisition failure, release after success/handled failure, concurrent queued writers validating fresh state, the selected mechanism's process-termination behavior, core check aggregation, caught commit failures, and surfaced incomplete rollback. At each public mutation boundary, verify the lock is acquired before discovery/snapshot and held through proposed-state validation and commit for `renameLogicalId` (including every internal rename variant: task, plan, plan-object, Epic, and phase), `cleanupTombstones`, `migrateSpecReferences`, and `repairSpecIndex`. Do not treat `applyFileTransaction` alone as proof of the pre-discovery lock boundary. T2C.6 tests `Command`, `Argument`, `Flag`, and `Command.runWith` against the local Effect v112 package; cover exactly `check`, `write`, `query`, `repair`, and `data`, plus settled argv/`--root`, human/JSON stdout, stderr routing, exit codes, help, and invalid arguments. Preserve grammar and CLI decisions.
  - **Depends/contracts:** T2B; T2C.4 also depends on the initial T3.2 check integration. T2C.6 precedes T3.1 and does not add or route mutating commands. BUILD_PLAN.md “Schema and parser ownership”, “Repository consistency and write guarantees”, and “CLI construction”; [Effect v4 Schema](https://effect.website/docs/v4/schema/introduction); `test/fixtures/input/`, `test/fixtures/expected/`, `test/fixtures/workflow/`, `test/fixtures/cli/input/`, `test/fixtures/cli/expected/`, `/Users/arpit/Developer/flow-state/package.json`, `/Users/arpit/Developer/flow-state/nub.lock`, `/Users/arpit/Developer/flow-state/packages/flow-state/src/cli/index.ts`, and `/Users/arpit/Developer/flow-state/node_modules/effect/src/unstable/cli/`.

## Stage 2 — workflow CLI, built on the core

- [ ] T3 — Implement the first `workflow` routes on the five-family dispatcher (`check`, `write`, `query`, `repair`, `data`).
  - **Scope:** Implement `workflow check [path]`, `workflow repair format [path] [--check|--write]`, and `workflow repair index [--dry-run]`. Check the repository, format supported files, and preflight discovery before atomically rebuilding the path-only index. Human-readable output is default. `--json` writes one machine-readable result to stdout, including check diagnostics; usage and operational errors go to stderr.
  - **Revisable defaults:** Current directory is the repository root; `--root <dir>` selects another root; omitted format path means the whole repository. Exact flags and nested spellings remain proposals.
  - **Slices:** T3.1 shared output/error contract; T3.2 repository check; T3.3 format repair; T3.4 index repair.
  - **TDD cases:** Paired CLI input/expected fixtures cover human and JSON checks (including diagnostics on stdout), usage/operational errors on stderr, formatter check/write, missing or stale index, duplicate spec IDs, and refusal without writes.
  - **Depends/contracts:** T2, T2A, and T2C.6. T3.1 precedes T3.2; T3.2's initial read-only check integration precedes T2C.4 extraction. T2C gates the later write slices. BUILD_PLAN.md “Files and discovery”, “Schema and parser ownership”, “Repository consistency and write guarantees”, and “CLI construction”; design/grammar-and-cli-proposal.md “Compact workflow CLI”.
- [ ] T3A — Implement CLI mutations for plans, Epics, phases, tasks, and distributed specs.
  - **Scope:** Add `write create <kind>`, `write edit <@id> [fields]`, and `write link add|remove <source> <target> --type <kind>`. Support title/status/priority, assignee claims, labels, defer dates, dated comments, tombstones/cleanup opt-in, multiline values, and the finite link types `parent`, `blocked-by`, `derives-from`, `satisfies`, and `spec-trace`. Validate under the repository lock and use the staged file transaction with the T2C rollback/crash-recovery boundary. `.spec DERIVES_FROM` remains one mixed `@plan`/`@task` array.
  - **Revisable defaults:** Require plan/Epic IDs; choose the next stable phase/task key unless `--id` is given; require a repository-relative path for distributed spec creation. Use repeated `--set field=value` for scalar values and `--file field=path` (or `-` for stdin) for multiline values.
  - **Slices:** T3A.1a plan/Epic create; T3A.1b phase/task create; T3A.1c distributed spec create; T3A.2 edit; T3A.3 link add/remove. Keep each artifact-model/verb slice independently testable and reviewable.
  - **TDD cases:** Temporary-repository input/expected cases cover create/edit by artifact kind, multiline edits, add/remove for each supported link, and invalid direction/cardinality/cycle, path/ID collision, and no-partial-write refusal.
  - **Depends/contracts:** T3, T2B, and T2C. BUILD_PLAN.md “References and graph behavior”, “.spec upgrade”, “Task model”, and “Repository consistency and write guarantees”; design/grammar-and-cli-proposal.md “Compact workflow CLI” and artifact examples.
- [ ] T3B — Implement read queries with human-readable and JSON output.
  - **Scope:** Add `query list`, `query show <@id> [--tree|--why]`, and `query next`. List filters cover text/status/Epic/phase/assignee/priority/label/ready/blocked. Show covers artifact/task trees, readiness explanations, and Epic/phase progress. `list --ready` returns all ready work; `next` returns one ready leaf by priority, then stable task key.
  - **Slices:** T3B.1 list and show; T3B.2 next/ready ordering.
  - **TDD cases:** Paired temporary-repository scenarios cover filters, cross-phase parent/child tasks, direct/inherited blockers, progress/status counts, empty results, ordering ties, `--tree`, `--why`, and equivalent JSON results.
  - **Depends/contracts:** T3, T2A, and T2C. BUILD_PLAN.md “References and graph behavior”, “Task model”, “Revisable implementation defaults”, and “Schema and parser ownership”; design/grammar-and-cli-proposal.md “Compact workflow CLI”.
- [ ] T3C — Expose tombstone cleanup, spec-reference migration, and one-time JSON portability.
  - **Scope:** Add `repair cleanup [--dry-run]`, `repair migrate spec-refs [--dry-run]`, and `data import [--dry-run] | export`. Cleanup removes only cleanup-marked tombstones with no incoming references. Migration exposes T2B’s all-or-nothing .spec migration.
  - **Revisable JSON defaults:** `{format, version, files:[{path, content}]}`; omit `spec.index`; export to stdout unless `--output` is set; import from stdin. Import adds files, treats identical paths as no-ops, refuses path/content or duplicate-ID conflicts before writing, then validates and regenerates the index.
  - **Slices:** T3C.1 cleanup route; T3C.2 spec migration route; T3C.3 JSON import/export.
  - **TDD cases:** Input/expected fixtures cover cleanup and migration previews/results and import/export round trips. Temporary repositories cover incoming-reference retention, ambiguous migration, conflicts, duplicate IDs, dry-run no-change, and transaction refusal.
  - **Depends/contracts:** T2B, T2C, and T3. BUILD_PLAN.md “Task model”, “.spec upgrade”, and “Repository consistency and write guarantees”; design/grammar-and-cli-proposal.md “Compact workflow CLI”.
- [ ] T4 — Package the stable `workflow` executable with Vite+ after command behavior and the repository model are stable.
  - **Scope:** Verify package entry point/name, runtime files, and invocation from a clean temporary consumer/install context. Keep development, build, and package checks reproducible through Nub/Vite+ scripts; do not publish in this task.
  - **Depends/reference:** T3, T3A, T3B, and T3C. `/Users/arpit/Developer/flow-state/package.json` and the repository’s Vite+ configuration.

## Coordination notes

- T1 and all source implementation are gated by completed T0. T1A and T1C may proceed in parallel after T1 if agents keep workflow models separate from .spec semantic files; do not add a second physical-line parser.
- T2 depends on the artifact and reference contracts from T1A/T1B/T1C. T2A and T2B depend on T2; T2C depends on T2B.
- T3.2 may land first as the initial read-only check integration; T2C.4 then extracts its repository-check composition into the shared core service. Complete the rest of T2C before implementing any CLI write route, including T3.3 format `--write`, T3.4 index repair, T3A mutations, and T3C cleanup/migration/import. T3.2 is not blocked by T2C.
- Stage 2 tasks depend on Stage 1 behavior. T3 establishes CLI/output conventions before T3A, T3B, or T3C. After T3, T3A, T3B, and T3C may proceed in parallel when their command scopes stay separate; T3C still requires T2B and T2C. T4 waits for all command families.
- Do not implement extra relationship kinds or Beads workflow gates without a concrete requirement.
