# Grammar and CLI Proposal

**Status:** Working design draft. The user decisions below are settled but may change. Grammar spellings are proposals where explicitly marked. Examples under design/ are illustrative, not active workflow records.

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
    spec.index

- The Epic directory supplies the Epic identity.
- epic.task stores the Epic title, status, description, and references.
- Each phase file declares its phase ID and title and contains all tasks for that phase.
- Task IDs and phase IDs have separate namespaces. Task order uses T1, T1A, T1B, T2; phase order uses P1, P1A, P1B, P2. Insertion never renumbers an existing ID.
- .spec files stay distributed near code. spec.index is a newline-separated list of repository-relative file paths, not basenames.

## Files and features

| File | Features represented |
|---|---|
| workflow/plans/<id>.plan | Plan title and goal; addressable outcomes (O), decisions (D), constraints (C), and questions (Q); no task/spec links. |
| workflow/tasks/<epic>/epic.task | Epic identity from epic <id>; title, status, description, plan provenance. Epics cannot nest. |
| workflow/tasks/<epic>/<phase>.task | Phase ID and title; all tasks in that phase; stable task IDs, separate title fields, status, priority, multiline details, parent, blockers, provenance, and outcome links. |
| Distributed *.spec | Existing spec sections and local declarations; qualified local and cross-file references; reference arrays; preserved multiline algorithm text and surrounding Markdown. |
| Root spec.index | Repository-relative spec file paths, one per line; repaired in sorted order. |
| src/language/workflow.langium (proposed) | Typed .plan and .task records, indentation, arrays, IDs, and multiline fields. |
| Existing .spec line grammar and semantic model | Keep the generic line-tree grammar; upgrade the semantic model, resolver, validator, and formatter for qualified references and arrays. |
| Workflow model, index, validator, formatter, CLI modules (proposed) | Typed records; repository discovery; stable-ID resolution; graph/progress queries; safe writes and diagnostics. |

## Task file example

The full examples are in examples/workflow/tasks/RebuildWorkflow/. This excerpt shows the heading/title split and multiline prose:

    phase P1
        title Core model

        tasks
            T1
                title Define the artifact and reference model
                status in_progress
                priority P1
                DERIVES_FROM [@plan.RebuildWorkflow.D1, @plan.RebuildWorkflow.C1]
                SATISFIES [@plan.RebuildWorkflow.O1]
                description
                    Define stable artifact IDs and the allowed reference directions.

                    Keep the source files readable and directly editable by humans.

Child ordering comes from the task key. Parent/child membership is an explicit relationship and does not imply execution order. Blocking links control readiness. A parent has at most one parent; each task may have multiple blockers and provenance/outcome references.

## .spec syntax and format changes

Keep the current spec Name header, local declaration IDs such as R1, sections such as requirements, model, operations, algorithm, and coverage, and four-space indentation. Upgrade every reference position to use qualified @ references. For example:

    owner TaskClaims
        invariants
            I1 A claim has one stable identity [@spec.TaskClaims.R1, @spec.TaskClaims.R2]

    algorithm
        resolve-reference
            1. Parse the artifact kind, stable ID, and optional local object ID.
                Preserve every qualifier so local and cross-file references share one shape.
            2. Resolve the target through repository discovery.

| Existing .spec area | Proposed change |
|---|---|
| Local object references such as R1 | Qualify as @spec.<spec-id>.R1. |
| Fields that refer to multiple objects | Use arrays, e.g. [@spec.TaskClaims.R1, @spec.TaskClaims.R2]. |
| Cross-artifact links | Use qualified @plan... and @task... references in the appropriate fields. |
| Path metadata such as location and realized-by | Keep as paths. |
| Multiline algorithm and prose | Preserve indentation, authored line breaks, and blank lines. |
| Markdown outside a fenced spec block | Preserve as today. |
| Old unqualified references | Convert using one-time migration; reject ambiguity without writing any files. |

The IMPLEMENTS and DEPENDS names are not final. The semantic model needs to represent spec traceability and non-owning derivation while retaining existing requirement, invariant, algorithm, and coverage meanings. A spec may outlive the task that motivated it.

## Compact workflow CLI

Use one command namespace and shared operations. Avoid separate epic, phase, task, plan, and spec command trees where the artifact type can be an argument. Human-readable output is the default; every read command supports --json, with diagnostics on stderr. Multiline edits accept stdin or a value file. Mutations are atomic, and bulk or risky changes support --dry-run.

| Command | Features |
|---|---|
| workflow check [path] | Validate syntax, required fields, IDs, reference direction, missing references, graph rules, and index consistency. |
| workflow format [path] [--check|--write] | Canonical formatting for one or all supported files; --check does not write. |
| workflow index repair [--dry-run] | Discover specs and rewrite root spec.index as sorted relative paths. Invalid specs or duplicate logical IDs prevent all writes. |
| workflow list [kind] [filters] | List plans, Epics, phases, tasks, or specs; filter or search by text, status, Epic, phase, assignee, priority, label, ready, or blocked. |
| workflow show <@id> [--tree\|--why] | Show an artifact, its hierarchy, references, progress, and why a task is or is not ready. |
| workflow create <kind> [options] | Create a plan, Epic, phase, task, or spec from a valid template; suggest the next stable key where applicable. |
| workflow edit <@id> [fields] | Update title, status, priority, fields, claims/assignee, labels, defer date, comments, and reference arrays. Tombstone tasks here with optional cleanup. Supports multiline input. |
| workflow link <add\|remove> <source> <target> --type <kind> | Add/remove parent, blocking, provenance, satisfaction, or spec-trace relationships; validate cardinality and cycles. Exact serialized names remain grammar details. |
| workflow next [filters] | Return the highest-priority ready leaf task, then stable task-key order. list --ready returns the full queue. |
| workflow cleanup [--dry-run] | Purge cleanup-marked tombstones with no incoming references; normal link removals also purge newly eligible tombstones. |
| workflow migrate spec-refs [--dry-run] | One-time upgrade to qualified .spec references and arrays. Refuse the entire write if any case is ambiguous. |
| workflow data <import\|export> [--dry-run] | One-time JSON portability; import previews changes before writing. Not a live sync mechanism. |

Commands intentionally folded into shared operations:

- list filters replace separate ready, blocked, search, phase-status, and Epic-status commands.
- show --tree and show --why replace separate tree, graph, refs, and blocker-explanation commands.
- edit handles status changes, claims, labels, priority, comments, array edits, and task tombstones; --cleanup opts a tombstone into automatic purge. There are no separate claim/release/close/reopen/delete command families.
- link handles add/remove for each relationship kind; reverse links are derived.
- cleanup is the recovery sweep for eligible tombstones; normal edits purge them as soon as the last incoming reference is removed.
- Progress is computed from unfinished leaf tasks and shown by list and show.

The basic graph follows Beads' distinctions between parent/child grouping, blocking dependencies, and non-blocking context edges; readiness and Epic progress are queries over that graph. Conditional workflow gates, wait-for-all behavior, external integrations, and ongoing sync are deferred. See the [Beads dependency and execution model](https://github.com/gastownhall/beads/blob/main/docs/MOLECULES.md), [Epic commands](https://github.com/gastownhall/beads/blob/main/plugins/beads/skills/beads/commands/epic.md), and [FAQ](https://github.com/gastownhall/beads/blob/main/docs/reference/faq.md).
