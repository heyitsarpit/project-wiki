# Specification Workflow

This glossary defines the records and relationships used by the repository's human-authored specification and work graph.

## Records and references

**Artifact**:
A project record represented as a plan, task, or specification file.

**Nested repository**:
A directory inside a repository that has its own `workflow/spec.index`; it is a separate repository and the outer one never reads its records.

**Logical ID**:
A stable name for a record or addressable object that does not depend on its file path.

**Local reference**:
A reference to an object in the same source file, written as @<logical-id>, such as @T1, @D2, or @R1.

**Cross-file reference**:
A reference to an object in another file, written using its existing qualified object notation, such as @plan.RebuildWorkflow.O1 or @task.RebuildWorkflow.T1A.

**Prose reference**:
A local or cross-file reference written inside prose (a description, comment, note, loop section or Spec text) rather than in a relationship field. It is checked like any other link but adds no relationship edge. Any object may link any object in prose; no limit applies by artifact kind.

**Link**:
A reference to an object, a file or a skill, stored once where it is written: in a relationship field or in prose. Backlinks are derived, never stored. A link that resolves to nothing is dangling; an object nothing links to is an orphan.

**Code link**:
`code:PATH`, `code:PATH:LINE` or `code:PATH#TEXT`, a link to a repository file, a line of it, or text in it.

**Skill link**:
`skill:NAME` or `skill:NAME#heading-slug`, a link to an installed skill, found through the ordered `skills` array of library roots in `workflow/config.json`. It began as a writing convention (the user, 2026-11-09) and became a checked link with the wiki proposal's L4.

**Decision (prose)**:
A paragraph led by `Decision (user|agent, date):`, followed by `Why:` and `Reverse:`. A writing convention, never checked; `workflow status` counts the ones agents made and `--decisions` prints each at the line of its lead. Nothing tracks whether the user has read one.

**Epic**:
A top-level work stream that groups tasks and cannot contain another Epic.

**Loop**:
The part of an Epic that says how its work is run: `skill` (its pin, `LIBRARY@REVISION`: the skills library, named by the folder of its root, and the revision that wrote it), then the `run`, `instructions`, `cadence` and `stops` sections, in that fixed order after the Epic's contract fields. An orchestrator pointed at the Epic file follows `run`.

**Note**:
An append-only, timestamped plain-text entry at the end of an Epic, recording a ruling, call, stop or event of the run. A correction is a new note linking the old one. Per-task notes stay Task comments.

**Log**:
An Epic's `log.task`, beside its `epic.task` and headed `log <ID>`, holding only that Epic's notes. When it holds notes the Epic file holds none, and new notes are appended to it. A dangling link in any Epic note is a warning, since a note records what was true when it was written.

**Brief**:
What a lead needs for one Task, derived by `workflow brief`: the Task, its phase card, the Spec and Plan items it links in full, the Epic's constraints whose scope covers its phase, and the notes that link any of them (its Notes section). Never stored.

**Phase**:
An ordered grouping of tasks within an Epic; it is not a task hierarchy level. Its optional description is the phase card (purpose, class, gates, budget), and dated comments record what happened to the phase as a whole.

**Task**:
An addressable work item that belongs to one Epic and one phase. It starts `draft`; `workflow open` turns a phase's draft Tasks `open` once the Epic is `active`.

**Priority**:
Task urgency ordered from lowest to highest: low, medium, high, max.

**Label**:
A short marker attached to a task for grouping or filtering.

**Spec**:
A durable technical expectation associated with code that may outlive the work that motivated it.
