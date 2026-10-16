# Workflow skill user testing

Date: 2026-10-01. Skills edited on main. Initial tests preceded the CLI fixes.

## Method

- Eleven distinct Luna agents ran at xhigh effort in isolated temporary repositories.
- Six tested CLI mechanics. Three wrote from feature briefs. Two tested revised skills fresh.
- Three original writers also repaired separate copies using revised guidance.
- Agents read frozen skills, their references, CLI help, and their own inputs or artifacts.
- They did not inspect implementation, project tests, or other agents' results.

The initial CLI cohort changed workflow artifacts through the CLI only.
Writing and revision runs could use direct edits when the skill prescribed them.
Shell commands could prepare inputs and inspect outputs.

## Outcomes

Initial writing exposed missing guidance for mandatory requirement coverage.
Two writers produced invalid Specs. A third omitted requirements to remain valid.
That third result failed the intended contract-writing goal.

The revised guide teaches proposed enforcement and local open evidence lanes.
All three assisted writing copies now validate and format cleanly.
The fresh writer produced two proposed Specs with five requirements and pending coverage.
Its eight follow-up editing cases passed. Parent checks confirm all four review repositories.

Reports preserve failed attempts, recovery, and corrected harness assertions.
A successful final check does not mean every attempted command succeeded.
The seeded Spec in the fresh CLI run was unchanged and still had a formatting difference.

## Guidance improved

- Distinguish creation arrays from repeated edit setters for labels and provenance.
- Explain readiness, starting work, date syntax, and the absence of atomic task claims.
- Teach body-only Spec inputs, existing destination directories, and pending coverage.
- Keep scratch artifacts outside scanned repositories. Use one stdin field per command.
- Preserve coherent phases, shorten table cells, and validate after direct edits.

Advanced notes cover typed requests, Markdown fences, index repair, and implicit cleanup.

## CLI issues found in the initial run

- Creating a second task in a populated phase fails with duplicate-field diagnostics.
- Two stdin fields can be accepted while the second field is silently cleared.
- Some multi-field long-text edits fail the model guard; separate edits recover.
- Leaf help advertises an invalid Spec status and unsupported Spec body editing.

The follow-up code fixes task and field indentation, rejects multiple stdin fields,
and corrects leaf help examples. The original run evidence remains unchanged.
The parent independently reproduced task append failure and the double-stdin data loss.

## Review artifacts

[Four Plans and run evidence](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/review.md)

The full corpus includes frozen skill versions, command logs, reports, and result assertions.
Saved location:

`/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01`

## Recorded action catalogue

Rows below come from recorded scenario goals, not an inferred coverage checklist.
Entries include probes, expected refusals, and recovery actions.

### creation

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/creation/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/creation/results.json)

| Entry | Action                                                                                                                  |
|-------|-------------------------------------------------------------------------------------------------------------------------|
| 1     | Prepare an empty repository for workflow work without creating artifacts.                                               |
| 2     | Create a Plan for reducing account-recovery failures, with a multi-paragraph goal.                                      |
| 3     | Update the goal with new risk constraints while retaining literal tokens and the existing title.                        |
| 4     | Create active account-recovery work with a meaningful description and link its origin Plan.                             |
| 5     | Split recovery work into email and trusted-device phases, with both generated and explicit task IDs.                    |
| 6     | Tag the retry task for recovery and identity work.                                                                      |
| 7     | Start implementation, raise priority, assign risk ownership, and add acceptance criteria without losing existing prose. |
| 8     | Attempt to create AccountRecovery again with conflicting content and ensure its approved goal survives.                 |
| 9     | Add an O1 outcome to the Plan through the CLI.                                                                          |

### graph

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/graph/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/graph/results.json)

| Entry | Action                                                                            |
|-------|-----------------------------------------------------------------------------------|
| 1     | Combine task filters with ready-state filtering.                                  |
| 2     | Check next selection, starting, and assignee filter semantics.                    |
| 3     | Complete a blocker and verify dependent task becomes ready.                       |
| 4     | Create a second phase and parent a task across phases.                            |
| 5     | Create an additional Task in a phase already containing a Task.                   |
| 6     | Attempt the reverse blocker edge and verify transactional refusal.                |
| 7     | Distinguish task satisfies outcome from task derives-from decision.               |
| 8     | Trace Spec to Task and Plan, inspect refs, and unlink one trace.                  |
| 9     | Test unlink source/target direction, removal of one blocker, and one-parent rule. |
| 10    | Defer otherwise-ready T2 and verify ready/next behavior.                          |
| 11    | Confirm task filters are unsupported for Spec lists.                              |

### text

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/text/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/text/results.json)

| Entry | Action                                                         |
|-------|----------------------------------------------------------------|
| 1     | quoted heredoc: dollars, backticks, paragraphs, bullets, table |
| 2     | file path with spaces from cwd separate from --root            |
| 3     | replace two long fields together from files                    |
| 4     | edit title while preserving untouched fields                   |
| 5     | append timestamped comment 1                                   |
| 6     | append timestamped comment 2                                   |
| 7     | set nullable assignee                                          |
| 8     | clear nullable assignee                                        |
| 9     | labels array input: bracketed unquoted form refused            |
| 10    | labels array probe: bracketed list with spaces                 |
| 11    | labels array probe: quoted list                                |
| 12    | labels array probe: comma-separated values                     |
| 13    | restore both long fields from named files                      |
| 14    | double stdin inputs: observed behavior                         |
| 15    | recover double stdin edit with named files                     |
| 16    | prepare long prose for formatting                              |
| 17    | format with two-space indentation                              |
| 18    | check two-space formatting                                     |
| 19    | format with four-space indentation                             |
| 20    | read-only check four-space formatting                          |
| 21    | final repository validation                                    |
| 22    | repair acceptance separately after two-file recovery refusal   |
| 23    | final four-space formatter write                               |
| 24    | final four-space formatter check                               |
| 25    | final repository validation after recovery                     |
| 26    | final saved-content audit                                      |

### specs

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/specs/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/specs/results.json)

| Entry | Action                                                                         |
|-------|--------------------------------------------------------------------------------|
| 1     | Discover existing Spec and its graph facts.                                    |
| 2     | Create a rich Spec from stdin and recover from unteachable requirement syntax. |
| 3     | Update Spec metadata and accepted status.                                      |
| 4     | Refuse traversal path without writes.                                          |
| 5     | Refuse duplicate Spec ID without writes.                                       |
| 6     | Probe Spec status validation and compare with create help.                     |
| 7     | Trace Spec to an existing task.                                                |
| 8     | Trace Spec to an outcome in an authored Plan.                                  |
| 9     | Probe body-edit boundary and compare generic edit help.                        |
| 10    | Probe filtered Spec list boundary.                                             |
| 11    | Format and preserve Markdown citation/code/evidence text.                      |
| 12    | Verify index synchronization and final repository state.                       |

### repair

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/repair/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/repair/results.json)

| Entry | Action                                                                                                  |
|-------|---------------------------------------------------------------------------------------------------------|
| 1     | Verify read-only formatting checks, supported indentation widths, writing, and idempotence.             |
| 2     | Preview and apply repair of a missing spec.index.                                                       |
| 3     | Preview and apply repair of an incorrect spec.index.                                                    |
| 4     | Check whether a malformed unrelated Spec blocks targeted formatting and whether CLI edit can repair it. |
| 5     | Compare a referenced marked tombstone and an unmarked tombstone.                                        |
| 6     | Observe what happens when a CLI edit makes an unreferenced tombstone eligible.                          |
| 7     | Verify unlink cleanup side effects after the final incoming reference is removed.                       |
| 8     | Check successful migration preview/apply no-op and probe a guessed legacy reference.                    |
| 9     | Verify malformed repository diagnostics during migration preview.                                       |
| 10    | Probe normal creation of a second task in a phase.                                                      |

### transfer

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/transfer/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/transfer/results.json)

| Entry | Action                                                                          |
|-------|---------------------------------------------------------------------------------|
| 1     | Prepare source fixtures covering Plan, Epic, Phase, Task, Spec, and references. |
| 2     | Compare export to a file and stdout.                                            |
| 3     | Initialize a fresh target repository from a different cwd.                      |
| 4     | Preview import from a different cwd and verify no preview writes.               |
| 5     | Import actual data from a different cwd and verify all artifact kinds/links.    |
| 6     | Repeat import of identical content.                                             |
| 7     | Exercise structured output on leaves.                                           |
| 8     | Test conflict refusal, rollback, index stability, and reference safety.         |
| 9     | Refuse malformed JSON input without changing target.                            |

### revision-cli

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/revision-cli/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/revision-cli/results.json)

| Entry | Action                                                      |
|-------|-------------------------------------------------------------|
| 1     | Initialize seeded sandbox                                   |
| 2     | Create Plans                                                |
| 3     | Create Epic and edit provenance                             |
| 4     | Create phases                                               |
| 5     | Create and edit multiple task labels                        |
| 6     | Defer, readiness, and reset                                 |
| 7     | Mixed stdin and file edit with literal text                 |
| 8     | Add work to a populated phase                               |
| 9     | Create proposed Spec with requirements and pending evidence |
| 10    | Edit Spec provenance                                        |
| 11    | Run typed query from skill example                          |
| 12    | Format, check, and preserve unrelated content               |

### writing-revision

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/writing-revision/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/writing-revision/results.json)

| Entry | Action                                     |
|-------|--------------------------------------------|
| 1     | plan-outcome-revision                      |
| 2     | task-acceptance-revision                   |
| 3     | dependency-link-unlink-readiness           |
| 4     | spec-body-edit-refusal-and-direct-recovery |
| 5     | proposed-status-protects-open-evidence     |
| 6     | spec-trace-to-plan-outcome                 |
| 7     | task-status-transition-and-restore         |
| 8     | task-title-and-repeated-label-edit         |

### replay-writing-recovery

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/replay-writing-recovery/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/replay-writing-recovery/results.json)

| Entry | Action                                          |
|-------|-------------------------------------------------|
| 1     | Read check diagnostics                          |
| 2     | Add proposed coverage rows                      |
| 3     | Explain readiness                               |
| 4     | Append a timestamped T1 comment                 |
| 5     | Format artifacts                                |
| 6     | Repair a formatter-merged question continuation |
| 7     | Check format and repository                     |
| 8     | Inspect Spec references                         |

### replay-writing-offline

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/replay-writing-offline/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/replay-writing-offline/results.json)

| Entry | Action |
|-------|--------|

### replay-writing-importer

[Report](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/replay-writing-importer/report.md) · [Recorded results](/Users/arpit/.codex/artifacts/workflow-skill-tests/2026-10-01/replay-writing-importer/results.json)

| Entry | Action                                                                    |
|-------|---------------------------------------------------------------------------|
| 1     | Shortened Plan tables and moved source relevance below the comparison.    |
| 2     | Added pending coverage and local open questions to each Spec requirement. |
| 3     | Regrouped tasks into three stages by direct source edit.                  |
| 4     | Removed the six emptied phase files P4 through P9.                        |
| 5     | Formatted changed artifacts and ran final checks.                         |
| 6     | Queried readiness and blocker explanations.                               |
| 7     | Queried both Spec reference graphs.                                       |
