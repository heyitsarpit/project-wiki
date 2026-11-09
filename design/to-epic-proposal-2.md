# Proposal 2: `to-epic` and `workstream`, the task list and the loop

Status: proposed, 2026-11-09. Prior art: [to-epic-proposal.md](to-epic-proposal.md) (v1), kept as is. Decided by the
user in this round are marked **decided**; everything else is proposed.

## Decided (the user, 2026-11-09)

1. **Two skills.** A roadmap today is both a task list and "a flexible loop with per project user instructions and
   lots of notes from ai and human all while things are being built". Both stay. `to-epic` produces the task list;
   a second skill produces and runs the loop.
2. **The loop skill is `workstream`** ("more formal, easier to understand for new users"). It replaces `roadmap` as
   the flagship entry point.
3. **The loop lives in the Epic's folder, not a new folder** ("it could be inside the epic … or in a file inside the
   epic folder"), and **not as a `.task` file**, since it doesn't follow Task syntax.
4. **It is a spec-lang artifact, not plain Markdown.** "This is meant to be a wiki style facilitation language and
   links are very important." Links in it are checked like links anywhere else.
5. **Notes stay plain text** ("keep things simple for now"): a dated entry with a prose body, no `by`/`kind`
   fields.

## Shape (proposed)

```text
workflow/tasks/V3/
  epic.task         the Epic and its contract: goal, stages, authority, glossary      // existing
  epic.workstream   the loop: skill, instructions, cadence, stops, agents, then notes // NEW artifact type
  P0.task           phase 0: its card, its Tasks, their comments                     // existing
  P1.task …
```

One Epic has at most one workstream. `roadmap.md`, `progress.md` and `workflow/roadmaps/` go away, as in v1.

## The artifact (proposed grammar, by example)

Keyword marks: **NEW**, existing, user-defined.

```text
workstream V3                                   // NEW: artifact keyword; user-defined: V3 (same id as the Epic)
epic          @epic.V3                          // NEW field; existing: @epic reference, checked
status        running                           // NEW field: draft, running, paused, done
skill         workstream@9b1dd09                // NEW field: the pinned loop skill and suite commit
instructions                                    // NEW section: the user's per-project rules, prose with links
    Opus reviews own 4 Haiku sidecars at effort high (the user, 2026-11-08).
    Small public API calls are the runner's; large ones stop (the user, 2026-11-08).
    Production code is built from Specs written with to-design; see @spec.Turn.
cadence                                         // NEW section
    Review every 60 minutes on the latest checkpoint; silent when idle.
stops                                           // NEW section
    Weekly usage 95%. A large public API change. A guarantee change.
note 2026-11-09T03:15:00Z                       // NEW entry: timestamp, then a plain-text body
    The user: "the plans will be so massive … just keep going". Phase 2 runs without a stop.
note 2026-11-09T04:02:00Z
    Call for the user's read: the per-record reset narrows Q1 (@task.V3.P1.T7). Reverse: one rule.
```

- **Sections are prose with links.** Any `@plan`, `@spec`, `@task` or `@epic` reference in any section or note is
  resolved by `workflow check`, and a dangling one fails.
- **Notes are append-only.** A correction is a new note that links the old one. Edits go through the formatter like
  any artifact.
- **What stays on Tasks:** per-task notes, results and timings remain Task comments (existing). The workstream's
  notes are about the run: instructions given, rulings, calls for the user's read, stops, hand-offs.

## The two skills

- **`to-epic`** (v1's renamed `roadmap`, narrowed). It produces the Epic and its phases. Every Task goes through
  `to-task` with v1's five-line block (misfire, gates, budget, blocking, reviews). It also keeps the pre-planning:
  classes, gates, authority, budget, cold read and approval.
- **`workstream`** (the flagship). It writes `epic.workstream` from the user's instructions, runs the loop, and calls
  `to-epic`/`to-task` whenever it adds work. v1's 17 run rules ("How the run works") and the review cron live here
  once. A project's own changes to them go in `instructions`, each with its source.
- **The `workflow` router** points at `workstream` as the entry point for long work.

## spec-lang changes (proposed)

- **W1. The `.workstream` artifact:** the fields and sections above, plus `note` entries. `workflow check` validates
  its fields, its sections' presence, its timestamps and its links.
- **W2. Links checked in all prose.** Today `workflow check` passes a dangling `@plan.Runtime.O99` written in plan
  text (found in the flow-state v3 run, 2026-11-09, on a scratch copy). Prose references in every artifact should
  be resolved. W1 depends on this.
- **W3. Phase `description` and comments** (v1's S1). The phase card sits with its phase.
- **Later, only if needed:** `workflow status @epic.V3` (active Task, ready queue, the last notes) and
  `workflow log @epic.V3` (workstream notes and Task comments in time order). Plain-text notes keep this open.

Dropped from v1: the Epic "Running" section (now the workstream), S2 Epic comments (now notes), S3 typed phase
fields, Q3 run-state options, and Q4 one Task per call (calls are notes that link what they're about).

## Open questions

**Q1. The file name.**
- A (recommended): `epic.workstream`, beside `epic.task`, so the pair reads together.
- B: `V3.workstream`, named by the Epic's id.

**Q2. The glossary.** spec-lang's CONTEXT.md defines an Epic as "a top-level work stream". With a `workstream`
artifact that reads as the same thing.
- A (recommended): an Epic is "a top-level body of work", and a workstream is "how an Epic's work is run: the
  instructions, cadence, stops and running notes".
- B: keep the Epic's definition and call the artifact something else.

**Q3. When to convert flow-state's v3 roadmap.**
- A (recommended): after W1 and W2 ship, between two builder checkpoints, cold-read against v1's mapping table.
- B: now, by hand, with W1's syntax checked later.

## Risks

- **A new artifact type is real grammar work:** a parser, a formatter, the CLI and the VS Code extension. W2 is
  worth doing first on its own.
- **Agents slip on syntax.** Every workstream brief must say how to add a note (the CLI, or Edit and then
  `workflow format`), and check runs after each note.
- **The formatter joins words** when it re-wraps a line with no trailing space (found in the v3 Spec work,
  2026-11-09). Notes are long prose, so fix it before W1.
