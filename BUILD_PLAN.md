# Build Plan and Decision Record

**Status:** Working draft. Decisions can be added, removed, or revised as the design evolves. This is the shared decision record, build procedure, and revisable starting task map.

## Current project baseline

The repository currently provides a line-oriented .spec parser, validator, formatter, and CLI with parse, check, and format operations. The design keeps the four-space, section-oriented authoring style and upgrades .spec references to qualified @ references and arrays. The normal reader will not retain the old reference syntax.

## Settled decisions

### Artifact model and hierarchy

- The artifact kinds are .plan, .task, and .spec.
- The flow is PLAN → TASK graph → just-in-time technical design → SPEC → CODE.
- A plan records outcomes, decisions, constraints, and open questions. Addressable plan objects use O, D, C, and Q IDs.
- An Epic is a top-level work stream. Epics cannot nest. Every regular task belongs to exactly one Epic and one phase.
- A task may have child tasks. Parentage, blocking dependencies, and non-blocking provenance/context are distinct relationships.
- A task's phase is a single-valued attribute, not a hierarchy level. Parent and child tasks may be in different phases of the same Epic.
- .spec files record durable technical expectations near code. A spec is derived in service of work, not owned by a task, and can outlive that task.
- The high-level reference direction is:
  - PLAN → no task or spec references
  - TASK → PLAN, not SPEC
  - SPEC → PLAN and TASK

### Files and discovery

- The standard workflow/plans and workflow/tasks folders are recursively included.
- Plans live at workflow/plans/<plan-id>.plan.
- Each Epic is a directory at workflow/tasks/<epic-id>/, with an epic.task metadata file.
- Each phase has one task file containing all tasks in that Epic phase: workflow/tasks/<epic-id>/<phase-id>.task.
- .spec files remain distributed beside relevant code.
- The repository root spec.index contains only newline-separated, repository-relative file paths. It contains no IDs or other metadata. workflow index repair discovers specs and writes the index deterministically. If any discovered spec is invalid or has a duplicate logical ID, repair reports diagnostics and leaves the index unchanged.
- A reference resolves by logical ID through repository discovery, not by embedding the source file path.

### Grammar and examples

- Keep the four-space indentation style in examples such as test/fixtures/expected/actor-lifecycle.spec.
- Epic files start with epic <id>; there is no kind field and no E suffix.
- Phase files start with phase <phase-id> and define a human-readable title.
- Each task is a short ID heading followed by a separate title field. Its Epic and phase come from its directory and file.
- Long fields use indented multiline blocks. Preserve authored line breaks and blank lines, including algorithm steps.
- Relationship fields use array notation so multiple references are representable. Parentage has a maximum of one parent; blocker, provenance, satisfaction, and spec trace collections may have multiple references.

### Stable IDs and ordering

- Logical IDs remain stable; changing the meaning of an artifact does not silently renumber its IDs.
- Task keys use T plus an ordered key. The sequence T1, T1A, T1B, T2 allows insertion without renumbering; deeper insertions such as T1A1A2B are allowed.
- Phase keys use the same ordering pattern with a P prefix: P1, P1A, P1B, P2.
- Task IDs are unique across all phase files in one Epic. Task and phase keys determine display order, not prerequisite order. Dependencies alone determine readiness.
- CLI creation recommends the next available key. Existing keys are never renumbered.
- A phase title rename keeps its ID. Changing a phase ID changes the phase filename and updates affected metadata atomically. A phase can be removed only when empty.

### References and graph behavior

- All reference syntax uses @, both locally and across files. Examples: @spec.TaskClaims.R1, @plan.RebuildWorkflow.O1, @task.RebuildWorkflow.T1A.
- Relationship collections use arrays, for example [@spec.TaskClaims.R1, @spec.TaskClaims.R2].
- Renaming a logical ID rewrites all affected references as one atomic operation with a preview.
- The initial relationship model represents:
  - parent/child grouping;
  - blocking dependencies, which gate readiness;
  - non-blocking provenance/context, which do not gate readiness;
  - links from tasks to plan outcomes they satisfy.
- A parent task's status is stored explicitly. Progress counts unfinished leaf tasks once; parent rows are not counted again. Tombstones do not count as active work and satisfy blockers. Progress includes a status breakdown.
- Sibling tasks are parallel by default. Parent or Epic blockers also make descendants not ready.
- Ready and blocked are computed from status, blockers, ancestors, and defer dates; they are not manually set statuses. Human-readable output is the default; read commands also support JSON, with diagnostics on stderr.
- .spec may reference plans and tasks. .task may reference plans but not specs. Plans reference neither tasks nor specs.

### .spec upgrade

- Keep the spec Name header, local declaration IDs, section structure, four-space nesting, and surrounding Markdown behavior.
- References to local objects become qualified, such as @spec.TaskClaims.R1. Cross-artifact references use @plan... and @task....
- Reference collections use arrays where multiple targets are allowed.
- Preserve path metadata such as location and realized-by as paths, not logical object references.
- Do not support the legacy reference syntax in the normal parser.
- Provide a one-time migration. It recognizes unambiguous existing references, previews every file, and refuses all writes if any reference is ambiguous. Migration writes atomically.

### Task model

- Follow Beads' task graph behavior while keeping records repository-native, human-editable, and directly editable.
- A regular task has a stable ID, title, explicit status, and priority. Optional fields include description, acceptance criteria, work type, assignee/claim, defer-until date, labels, and dated comments. Estimates and fixed due dates are deferred from v1.
- Statuses are draft, open, in_progress, review, done, and tombstone. Readiness and blocked state are computed. task next is ordered by priority first (P0 highest through P4) and stable task key second.
- Support dependency add/remove, ready and blocked queries, claims/assignment, search and filters, parent/child trees, and Epic/phase progress.
- One-time JSON import/export supports portability. Ongoing synchronization, external integrations, conditional workflow gates, and wait-for-all gates are outside the first CLI release.
- Deleting a task retains an ID-preserving tombstone with title and reason. Tombstones resolve references and count as complete for blockers. --cleanup opts a tombstone into automatic purge once no incoming reference of any kind remains; a cleanup sweep finds eligible tombstones.
- Epics are closed or archived, not removed while they contain tasks. A phase is removable only when empty.

## Build procedure

1. Finalize the core artifact model, grammar, IDs, references, graph semantics, repository discovery, validation, and formatting.
2. Implement and stabilize that core infrastructure.
3. Map and build the product features through the workflow CLI. Each capability should have a human-editable file representation and a corresponding CLI operation or query.
4. Keep the decision record and examples current as decisions are added or revised.

The core grammar and infrastructure come first. CLI feature development follows, with the CLI as the primary interaction surface for agents.

## Proposed implementation task map

This is the starting task list, not a frozen commitment. Keep it revisable as grammar details become concrete.

### Stage 1: Core grammar and infrastructure

1. Specify the typed models and serialized grammar for plans, Epics, phases, tasks, and upgraded specs, including arrays and multiline text.
2. Implement parsing and canonical formatting for plan and task files; upgrade spec reference parsing and formatting without a legacy reader.
3. Implement repository discovery for included workflow folders and distributed specs; make spec.index repair sorted, path-based, and atomic.
4. Implement stable ID lookup, qualified reference resolution, relationship validation, direction rules, uniqueness, and cycle diagnostics.
5. Implement task graph calculations for parent/child structure, blockers, readiness, claims, priorities, tombstones, and leaf-based progress.
6. Implement safe ID/phase renames and the one-time spec-reference migration with preview and all-or-nothing writes.

### Stage 2: workflow CLI

1. Expose check, format, and index repair through the workflow command, with human output and JSON output.
2. Add create and edit for plans, Epics, phases, tasks, and specs, including multiline input and atomic writes.
3. Add link operations for parentage, blockers, provenance, satisfaction, and spec traceability.
4. Add list, show, and next queries for filters, search, trees, readiness explanations, and Epic/phase progress.
5. Add tombstone cleanup and one-time JSON import/export.

## Remaining implementation-level choices

These do not change the settled product direction and can be finalized while writing the detailed grammar and CLI specifications:

- Exact serialized field names and punctuation for relationship arrays and dated comments.
- The key allocator and comparator details for every insertion gap.
- Exact JSON import/export envelope and command flags.
- Complete lifecycle transition rules and diagnostic wording.
