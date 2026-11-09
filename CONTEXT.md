# Specification Workflow

This glossary defines the records and relationships used by the repository's human-authored specification and work graph.

## Records and references

**Artifact**:
A project record represented as a plan, task, or specification file.

**Logical ID**:
A stable name for a record or addressable object that does not depend on its file path.

**Local reference**:
A reference to an object in the same source file, written as @<logical-id>, such as @T1, @D2, or @R1.

**Cross-file reference**:
A reference to an object in another file, written using its existing qualified object notation, such as @plan.RebuildWorkflow.O1 or @task.RebuildWorkflow.T1A.

**Prose reference**:
A local or cross-file reference written inside prose (a description, comment, note, loop section or Spec text) rather than in a relationship field. It is checked like any other link but adds no relationship edge.

**Skill name convention**:
Skills are named in prose as `skill:NAME`, such as `skill:policy-testing`. This is a writing convention, not a reference kind: nothing resolves or checks it.

**Epic**:
A top-level work stream that groups tasks and cannot contain another Epic.

**Phase**:
An ordered grouping of tasks within an Epic; it is not a task hierarchy level.

**Task**:
An addressable work item that belongs to one Epic and one phase.

**Priority**:
Task urgency ordered from lowest to highest: low, medium, high, max.

**Label**:
A short marker attached to a task for grouping or filtering.

**Spec**:
A durable technical expectation associated with code that may outlive the work that motivated it.
