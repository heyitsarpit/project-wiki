# Grammar and CLI Proposal

**Status:** Working design draft. BUILD_PLAN.md owns settled semantics. Field names and punctuation in examples and EBNF are syntax proposals unless BUILD_PLAN.md marks them settled. Examples under design/ are illustrative, not active workflow records.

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
- epic.task stores the Epic title, distinct Epic lifecycle status, description, and references.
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
| Shared generic line grammar and semantic models | Keep the existing generic line-tree parser as the syntax layer for all artifacts; add typed plan, task, and upgraded spec models, then validate and format those models. |
| Workflow model, index, validator, formatter, CLI modules (proposed) | Typed records; repository discovery; stable-ID resolution; graph/progress queries; safe writes and diagnostics. |

## Schema constraints

- The same generic physical-line grammar parses .plan, .task, and .spec files. The EBNF below describes typed records and validation constraints layered over its line tree; it does not propose a second parser.
- A plan has one title and goal and addressable outcomes, decisions, constraints, and questions. It has no task or spec references.
- An Epic is top-level. The settled policy is that Epics are closed or archived, not removed while they contain tasks. Recommended schema proposal: active, closed, and archived Epic states, separate from the six settled task statuses; closed or archived Epics have no ready descendants.
- Each task has exactly one title, status, and priority. Optional scalar fields occur at most once; labels and dated comments may repeat.
- Each relationship collection is one array-valued field. Parent accepts zero or one task reference in the same Epic; blocker collections may contain multiple task references; provenance references plans; satisfaction references plan outcomes. Every task in an Epic inherits the Epic's blockers.
- The relationship vocabulary is finite: parent, blocker, provenance, satisfaction, and spec traceability. The spellings shown below are proposals; no generic relationship-kind registry is part of the schema.
- Across artifact kinds, plans reference neither tasks nor specs; task provenance/satisfaction references plans but not specs; specs may reference plans and tasks by logical ID. Task parent/blocker fields still reference tasks within the task graph. spec.index remains a sorted, newline-separated list of repository-relative spec paths.
- Four spaces represent one structural level. Multiline fields preserve authored line breaks and blank lines without wrapping or reflow.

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

The proposed Epic record uses the separate Epic lifecycle and stores blockers as task references. Each task in the Epic inherits those blockers:

    epic RebuildWorkflow
        title Rebuild the workflow and spec system
        status active
        BLOCKED_BY [@task.Foundation.T1]
        DERIVES_FROM [@plan.RebuildWorkflow.O1]

The proposed task and Epic relationship fields are PARENT, BLOCKED_BY, DERIVES_FROM, and SATISFIES. DERIVES_FROM accepts plan references; SATISFIES accepts outcome references. Epic and task BLOCKED_BY arrays accept task references. Parent and blocker cycles are validation errors. Relationship fields use arrays even for a single target.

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
| Cross-artifact links | Use qualified @plan... and @task... references in typed spec trace fields. |
| Path metadata such as location and realized-by | Keep as paths. |
| Multiline algorithm and prose | Preserve indentation, authored line breaks, and blank lines. |
| Markdown outside a fenced spec block | Preserve as today. |
| Old unqualified references | Convert using one-time migration; reject ambiguity without writing any files. |

The spec semantic model needs typed fields for traceability and non-owning derivation while retaining existing requirement, invariant, algorithm, and coverage meanings. IMPLEMENTS and DERIVES_FROM are proposed spellings; their target kinds and cardinalities follow BUILD_PLAN.md. A spec may outlive the task that motivated it. Path-valued metadata such as location and realized-by is never resolved as a logical reference.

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
| workflow edit <@id> [fields] | Update title, status, priority, fields, the single-valued assignee/claim, labels, defer date, dated comments, and reference arrays. Tombstone tasks here with optional cleanup. Supports multiline input. |
| workflow link <add\|remove> <source> <target> --type <parent\|blocked-by\|derives-from\|satisfies\|spec-trace> | Add/remove one finite named relationship; validate direction, cardinality, and relevant cycles. Type spellings are proposals and cannot add custom edge kinds. |
| workflow next [filters] | Return the highest-priority ready leaf task, then stable task-key order. list --ready returns the full queue. |
| workflow cleanup [--dry-run] | Purge cleanup-marked tombstones with no incoming references; normal link removals also purge newly eligible tombstones. |
| workflow migrate spec-refs [--dry-run] | One-time upgrade to qualified .spec references and arrays. Refuse the entire write if any case is ambiguous. |
| workflow data <import\|export> [--dry-run] | One-time JSON portability; import previews changes before writing. Not a live sync mechanism. |

Commands intentionally folded into shared operations:

- list filters replace separate ready, blocked, search, phase-status, and Epic-status commands.
- show --tree and show --why replace separate tree, graph, refs, and blocker-explanation commands.
- edit handles status changes, assignee claims, labels, priority, dated comments, array edits, and task tombstones; --cleanup opts a tombstone into automatic purge. There are no separate claim/release/close/reopen/delete command families. Claims use the assignee field and have no lease or renewal fields in v1.
- link handles add/remove for each relationship kind; reverse links are derived.
- cleanup is the recovery sweep for eligible tombstones; normal edits purge them as soon as the last incoming reference is removed.
- Progress is computed from unfinished leaf tasks and shown by list and show.

The basic graph follows Beads' distinctions between parent/child grouping, blocking dependencies, and non-blocking provenance/context edges; readiness and Epic progress are queries over that graph. Relationship kinds are the finite set in BUILD_PLAN.md; there is no open-ended link registry. Conditional workflow gates, wait-for-all behavior, external integrations, and ongoing sync are deferred. See the [Beads dependency and execution model](https://github.com/gastownhall/beads/blob/main/docs/MOLECULES.md), [Epic commands](https://github.com/gastownhall/beads/blob/main/plugins/beads/skills/beads/commands/epic.md), and [FAQ](https://github.com/gastownhall/beads/blob/main/docs/reference/faq.md).
