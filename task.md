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
3. Use paired input and expected files for every new canonical artifact format. Use temporary repositories for CLI mutations, migration, index repair, and JSON import/export.
4. Keep each task within its listed file area. Parallelize tasks only when their scopes and prerequisites do not overlap.
5. The coding agent runs the focused check, reviews its own diff, and commits the slice. A separate reviewer checks behavior, scope, and regressions. Delegate fixes to the same coding agent; then rerun review/checks before integrating the commit.
6. Integrate verified commits in dependency order. Keep task.md current and report the exact commit and check results at each checkpoint.

Tests should exercise user-facing file and CLI behavior, not private implementation details.

## Stage 1 — Core grammar and infrastructure

- [x] T0 — Reconcile the accepted artifact, reference, lifecycle, cardinality, and relationship schema across BUILD_PLAN.md and design/. Docs only; no source implementation.
- [x] T1 — Adopt Vite+ for development and checks. Match the local Flow State Vite+ conventions; establish the repository's check and test commands while retaining Langium generation. Keep the eventual published CLI package for Stage 2.
- [ ] T1A — Define workflow artifact models and validation over the shared generic line parser. Specify and implement plan, Epic, phase, and task structures from the T0 schema; keep task and phase insertion IDs stable and ordered.
- [ ] T1B — Parse and format workflow artifacts. Support four-space nesting, arrays, and multiline content. Add paired fixtures under the existing input/expected convention.
- [ ] T1C — Upgrade .spec reference parsing and formatting. Validate qualified local @spec references and local declaration targets, including local test targets in coverage.proven-by; preserve Markdown and path metadata. Parse and preserve top-level DERIVES_FROM arrays without cross-file lookup. The regular reader accepts only the upgraded syntax.
- [ ] T2 — Add repository discovery and spec.index repair. Scan candidate .spec files independently of spec.index; prune `.git/`, `node_modules/`, `dist/`, `src/language/generated/`, and `test/fixtures/`, and do not follow symlinked directories. Allow same basenames because paths identify files. Preflight parsing/local-schema validation and duplicate spec IDs, then atomically write sorted POSIX repository-relative paths.
- [ ] T2A — Implement cross-file reference validation, graph validation, and queries. Resolve .spec DERIVES_FROM plan/task targets after T2 discovery; enforce cross-file direction, stable-ID uniqueness, hierarchy and cycle rules; calculate readiness, blockers, task/phase/Epic progress, and priority order.
- [ ] T2B — Add safe graph mutations and migration. Implement atomic reference/ID updates, task tombstones and cleanup eligibility, phase rename rules, and all-or-nothing migration of unambiguous legacy .spec references.

## Stage 2 — workflow CLI, built on the core

- [ ] T3 — Add the unified `workflow` CLI foundation. Expose `workflow check [path]`, `workflow repair format [path] [--check|--write]`, and `workflow repair index [--dry-run]`; keep readable output by default and support JSON for agent use. The top-level families are check, write, query, repair, and data; exact nested spellings and flags remain proposals.
- [ ] T3A — Add `workflow write create <kind>`, `workflow write edit <@id> [fields]`, and `workflow write link add|remove <source> <target> --type <kind>`. Cover plans, Epics, phases, tasks, and specs; support multiline values, reference arrays, claims, priority, labels, comments, and atomic writes.
- [ ] T3B — Add `workflow query list [kind] [filters]`, `workflow query show <@id> [--tree|--why]`, and `workflow query next [filters]`. Support search, trees, readiness explanations, and Epic/phase progress; next selects a ready leaf by priority then task key.
- [ ] T3C — Add `workflow repair cleanup [--dry-run]`, `workflow repair migrate spec-refs [--dry-run]`, and `workflow data import|export [--dry-run]`. Sweep eligible tombstones; expose .spec migration and one-time JSON import/export.
- [ ] T4 — Create the CLI package. Package the workflow executable with Vite+ after command behavior and the repository model are stable.

## Coordination notes

- T1 and all source implementation are gated by completed T0. T1A and T1C may proceed in parallel after T1 if agents keep workflow models separate from .spec semantic files; do not add a second physical-line parser.
- T2 depends on the artifact and reference contracts from T1A/T1B/T1C. T2A and T2B depend on T2.
- Stage 2 tasks depend on Stage 1 behavior. T3A and T3B can proceed in parallel only after command and model contracts are stable.
- Do not implement extra relationship kinds or Beads workflow gates without a concrete requirement.
