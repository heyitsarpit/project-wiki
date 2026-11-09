# Grammar and CLI Proposal

**Status:** Working design draft. BUILD_PLAN.md owns settled semantics. Where BUILD_PLAN.md settles spelling or formatting, examples and EBNF follow that contract. Examples under design/ are illustrative, not active workflow records.

## Repository layout

    workflow/
        plans/
            RebuildWorkflow.plan
        tasks/
            RebuildWorkflow/
                epic.task
                P1.task
                P1A.task
                P2.task
    workflow/spec.index

- The Epic directory supplies the Epic identity.
- epic.task stores the Epic title, distinct Epic lifecycle status, description, and references.
- Each phase file declares its phase ID and title and contains all tasks for that phase.
- Task IDs and phase IDs have separate namespaces. Task order uses T1, T1A, T1B, T2; phase order uses P1, P1A, P1B, P2. Insertion never renumbers an existing ID.
- .spec files stay distributed near code. workflow/spec.index is a sorted, newline-separated list of POSIX repository-relative file paths, not basenames.

## Files and features

| File | Features represented |
|---|---|
| workflow/plans/<id>.plan | Plan title and goal; addressable outcomes (O), decisions (D), constraints (C), and questions (Q) |
| workflow/tasks/<epic>/epic.task | Epic identity from epic <id>; title, status, description, plan provenance. Epics cannot nest. |
| workflow/tasks/<epic>/<phase>.task | Phase ID and title; all tasks in that phase; stable task IDs, separate title fields, status, priority, multiline details, parent, blockers, provenance, and outcome links. |
| Distributed *.spec | Existing spec sections and local declarations; bare same-file references, qualified cross-file references, and one optional top-level derivation array; preserved multiline algorithm text and surrounding Markdown. |
| Root workflow/spec.index | Sorted POSIX repository-relative spec file paths, one per line; same basenames are allowed. |
| Shared generic line grammar and semantic models | Keep the existing generic line-tree parser as the syntax layer for all artifacts; add typed plan, task, and upgraded spec models, then validate and format those models. |
| Workflow model, index, validator, formatter, CLI modules (proposed) | Typed records; repository discovery; stable-ID resolution; graph/progress queries; safe writes and diagnostics. |

## Schema constraints

- The same generic physical-line grammar parses .plan, .task, and .spec files. The EBNF below describes typed records and validation constraints layered over its line tree; it does not propose a second parser.
- Candidate .spec discovery scans the repository independently of workflow/spec.index and prunes .git, node_modules, generated output, and test/fixtures. workflow/spec.index is a sorted list of POSIX repository-relative paths; path identity allows same-basename specs.
- A plan has one title and goal and addressable outcomes, decisions, constraints, and questions. Its prose may link any object.
- An Epic is top-level. The settled policy is that Epics are closed or archived, not removed while they contain tasks. Recommended schema proposal: active, closed, and archived Epic states, separate from the six settled task statuses; closed or archived Epics have no ready descendants.
- Each task has exactly one title, status, and priority. Priority values are `low`, `medium`, `high`, and `max`. Optional scalar fields occur at most once. Labels use one array-valued field, `labels [value1, value2]`, and repeated singular label fields are invalid. Dated comments may repeat.
- Each relationship collection is one array-valued field. Parent accepts zero or one task reference in the same Epic; blocker collections may contain multiple task references; provenance references plans; satisfaction references plan outcomes. Every task in an Epic inherits the Epic's blockers.
- The relationship vocabulary is finite: parent, blocker, provenance, satisfaction, and spec traceability; no generic relationship-kind registry is part of the schema.
- Prose may link any object. Typed fields keep their targets: task `derives_from`/`satisfies` reference plans; a .spec references plans and tasks only through its top-level `derives_from` array. Task `parent`/`blocked_by` fields still reference tasks within the task graph. `workflow/spec.index` remains a sorted, newline-separated list of POSIX repository-relative spec paths.
- A .spec has at most one optional top-level `derives_from` array, whose entries may mix qualified @plan and @task references.
- A bare @<logical-id> is always scoped to the current source file and never falls back to repository lookup. Qualified references use existing object notation and usually identify cross-file targets. Qualified references that resolve to the source file are accepted and canonicalized by the formatter to bare @<logical-id>; cross-file references remain qualified. The same-file examples are @T1 for a task, @D2 for a plan object, and @R1 for a spec declaration.
- Local declaration links use bare @<logical-id> references or arrays of them; `coverage.proven_by` contains local @<test-id> references only. Other .spec field cardinalities remain proposals.
- Indent only where repeated siblings or section boundaries need disambiguation. Flatten singleton direct metadata fields at the true file root, including plan and spec fields. Titled IDs use exactly two spaces before their title; child content begins in the title-aligned column. Align sibling key/value attributes to one value column, like gofmt. Every field can span multiple lines; canonical output wraps at 120 columns (100 before 2026-11-09) with indentation-aligned continuations and no visible trailing marker. Preserve authored hard line breaks; blank lines preserve paragraph breaks. Formatting defaults to four-space indentation and supports --indent-width 2|4.

## Task file example

The full examples are in test/fixtures/rebuild-workflow/workflow/tasks/RebuildWorkflow/. This excerpt shows root-level phase metadata, the task-ID/title split, and multiline prose:

```workflow
phase P1
title Core model

tasks
    T1
        title        Define the artifact and reference model
        status       in_progress
        priority     high
        labels       [grammar, references]
        derives_from  @plan.RebuildWorkflow.{D1,C1}
        satisfies    [@plan.RebuildWorkflow.O1]
        description
            Define stable artifact IDs and the allowed reference directions.
            Keep the source files readable and directly editable by humans.
```

Child ordering comes from the task key. Parent/child membership is an explicit relationship and does not imply execution order. Blocking links control readiness. A parent has at most one parent; each task may have multiple blockers and provenance/outcome references.

The proposed Epic record uses the separate Epic lifecycle and stores blockers as task references. Each task in the Epic inherits those blockers:

```workflow
epic         RebuildWorkflow
title        Rebuild the workflow and spec system
status       active
blocked_by   [@task.Foundation.T1]
derives_from  [@plan.RebuildWorkflow.O1]
```

Each Epic's title, status, and relationship fields begin at column zero. A phase file keeps `phase`, `title`, and `tasks` at column zero; task IDs indent four spaces and their fields indent eight spaces.

The task and Epic relationship fields are `parent`, `blocked_by`, `derives_from`, and `satisfies`. `derives_from` accepts plan references; `satisfies` accepts outcome references. Epic and task `blocked_by` arrays accept task references. Parent and blocker cycles are validation errors. Relationship fields are arrays semantically, including when a field has one target. Shared-prefix brace syntax such as `derives_from @plan.RebuildWorkflow.{D1,C1}` expands to the corresponding ordered array.

## .spec syntax and format changes

Keep the current spec Name header, local declaration IDs such as R1, sections such as requirements, model, operations, algorithm, and coverage. Use bare @<logical-id> references for same-file targets and qualified @ notation for cross-file targets. The parser accepts qualified same-file input and the formatter emits the bare form. References to other files remain qualified. Metadata fields at the true file root begin in column zero. Repeatable declaration entries indent under their section; titled IDs use two spaces before the title and child content aligns with the title. Owner sections are repeatable top-level service declarations: each names a service that owns runtime state, with that service's invariants nested under it. `argument` content belongs under its operation. See `test/fixtures/design-specs/TaskClaims.spec` for the reference model and `test/fixtures/design-specs/ExecutionRun.spec` for multiple service owners.

```workflow
owner TaskClaims
    lifetime  one reference-resolution operation
    state     source file, local declaration index, resolved target

    invariants
        I1  every task claim has one stable identity [R1 R2]

operations
    resolveClaim(reference) -> Claim
        argument
            Logical references remain stable when a file moves.
            Repository discovery supplies the physical path without storing it in the reference.
```

| Existing .spec area | Proposed change |
|---|---|
| Local declaration links | Use bare @<local-id> references or arrays of them; qualified same-file input formats back to the bare form. |
| Top-level spec derivation | At most one optional `derives_from` array; entries may mix @plan... and @task... references. |
| `coverage.proven_by` | Use local @<test-id> references only; qualified same-file input formats back to the bare form. |
| Path metadata such as `location` and `realized_by` | Keep as paths. |
| Multiline algorithm and prose | Preserve indentation, authored line breaks, and blank lines. |
| Markdown outside a fenced spec block | Preserve as today. |
| Obsolete pre-upgrade references | Convert using one-time migration; reject ambiguity without writing any files. Bare @<id> same-file references are part of the current syntax. |

The .spec semantic model keeps typed local declaration links and a non-owning `derives_from` relation while retaining existing requirement, invariant, algorithm, and coverage meanings. `derives_from` accepts plan/task references as specified in BUILD_PLAN.md. A spec may outlive the task that motivated it. Path-valued metadata such as `location` and `realized_by` is never resolved as a logical reference.

T1C established the initial qualified-reference parser and formatter. Follow-up tasks T1D–T1F accept bare same-file references, validate them only against declarations in their source file, and canonicalize qualified same-file input to bare @<logical-id> while preserving qualified cross-file references. T2 discovers workflow artifacts and candidate specs independently of `workflow/spec.index`, preflights parsing/local schema and duplicate spec IDs, then repairs the sorted POSIX path index atomically. T2A performs repository-wide lookup of `derives_from` plan/task targets and validates cross-file direction and graph rules.

## Compact workflow CLI

Use one command namespace and shared operations. Keep five top-level `workflow` command families: `check`, `write`, `query`, `repair`, and `data`. The exact nested subcommand, argument, and flag spellings below are proposals. Avoid separate epic, phase, task, plan, and spec command trees where the artifact type can be an argument. Human-readable output is the default; every read command supports `--json`, with diagnostics on stderr. Multiline edits accept stdin or a value file. Mutations are atomic, and bulk or risky changes support `--dry-run`.

| Command family | Proposed invocations and features |
|---|---|
| `check` | `workflow check [path]` validates syntax, required fields, IDs, reference direction, missing references, graph rules, and index consistency. |
| `write` | `workflow write create <kind> [options]` creates a plan, Epic, phase, task, or spec from a valid template and suggests the next stable key where applicable. `workflow write edit <@id> [fields]` updates title, status, priority, assignee/claim, labels, defer dates, dated comments, arrays, and tombstones; `--cleanup` opts a tombstone into automatic purge. Multiline values accept stdin or a value file. `workflow write link <add\|remove> <source> <target> --type <parent\|blocked-by\|derives-from\|satisfies\|spec-trace>` changes one finite named relationship and validates direction, cardinality, and relevant cycles; custom relationship kinds are not supported. |
| `query` | `workflow query list [kind] [filters]` lists artifacts and supports text, status, Epic, phase, assignee, priority, label, ready, and blocked filters. `workflow query show <@id> [--tree\|--why]` shows an artifact, hierarchy, references, progress, and readiness explanation. `workflow query next [filters]` returns the highest-priority ready leaf, then stable task-key order; `workflow query list --ready` returns the full queue. |
| `repair` | `workflow repair format [path] [--check\|--write]` canonicalizes supported files (`--check` does not write). `workflow repair index [--dry-run]` discovers candidate specs independently of workflow/spec.index and rewrites sorted POSIX relative paths; parse/local-schema errors or duplicate spec IDs prevent all writes, and same basenames are allowed. `workflow repair cleanup [--dry-run]` purges cleanup-marked tombstones with no incoming references. `workflow repair migrate spec-refs [--dry-run]` upgrades qualified .spec references and arrays, refusing the entire write if any case is ambiguous. |
| `data` | `workflow data <import\|export> [--dry-run]` provides one-time JSON portability; import previews changes before writing. It is not a live sync mechanism. |

Behavior shared across command families:

- Query filters replace separate ready, blocked, search, phase-status, and Epic-status commands; query show `--tree` and `--why` replace separate tree, graph, refs, and blocker-explanation commands.
- Write edit handles status changes, assignee claims, labels, priority, dated comments, array edits, and task tombstones. There are no separate claim/release/close/reopen/delete families. Claims use the assignee field and have no lease or renewal fields in v1.
- Write link handles add/remove for each relationship kind; reverse links are derived. Repair cleanup is the recovery sweep for eligible tombstones; normal edits purge them as soon as the last incoming reference is removed.
- Progress is computed from unfinished leaf tasks and shown by query list and show.

The basic graph follows Beads' distinctions between parent/child grouping, blocking dependencies, and non-blocking provenance/context edges; readiness and Epic progress are queries over that graph. Relationship kinds are the finite set in BUILD_PLAN.md; there is no open-ended link registry. Conditional workflow gates, wait-for-all behavior, external integrations, and ongoing sync are deferred. See the [Beads dependency and execution model](https://github.com/gastownhall/beads/blob/main/docs/MOLECULES.md), [Epic commands](https://github.com/gastownhall/beads/blob/main/plugins/beads/skills/beads/commands/epic.md), and [FAQ](https://github.com/gastownhall/beads/blob/main/docs/reference/faq.md).
