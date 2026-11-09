# Proposal 3: `to-epic` and `to-loop`, the loop inside the Epic

Status: proposed, 2026-11-09. Prior art: [to-epic-proposal.md](to-epic-proposal.md) (v1) and
[to-epic-proposal-2.md](to-epic-proposal-2.md) (v2, a separate `.workstream` artifact), both kept as is. Items the
user decided are marked **decided**; everything else is proposed.

## Decided (the user, 2026-11-09)

1. **Two skills.** A roadmap is both a task list and "a flexible loop with per project user instructions and lots of
   notes from ai and human all while things are being built". Both stay. `to-epic` produces the task list; the loop
   skill (named in item 5) produces the loop and is the flagship entry point.
2. **Not a new folder, not a `.task` Task**, and **not plain Markdown**: "this is meant to be a wiki style
   facilitation language and links are very important."
3. **Notes are plain text** ("keep things simple for now"): a dated entry with a prose body.
4. **The Epic keeps its name.** "Each workstream can have sub workstreams and it's not well defined what a
   workstream is. Renaming epic is too much work for now."
5. **The skills are `to-epic` and `to-loop`** ("workstream is not good … it should be something simple"; "to-loop is
   fine"), replacing the name `workstream` chosen earlier the same day.
6. **The loop is self-describing.** "The instructions for running the loop will be built into the loop itself, so a
   new orchestrator will be pointed to the local epic file … and told to run it." There is no runner skill:
   `to-loop` writes the run procedure into the Epic, and an orchestrator follows the file.
7. **The loop lives in the Epic file** (the user accepted this proposal's shape, 2026-11-09).

## Proposed: the loop lives in the Epic

The user asked why the loop can't go in the Epic file. It can, and that beats v2's separate artifact. The loop needs
only an extension of the Epic grammar: no new parser, formatter, CLI or editor support. The Epic is mostly empty
today, so the loop gives it a purpose. It also needs no fields pointing back at the Epic, because the Epic's own
`status` already says whether it is running.

```text
workflow/tasks/V3/
  epic.task       the Epic: contract first, then the loop, then notes        // existing file
  P0.task …       phases, Tasks, Task comments                               // existing
```

```text
epic V3                                         // existing
title         Flow State v3 production          // existing
status        active                            // existing: draft, active, archived ("active" = the loop runs)
description                                     // existing: goal, stages, authority, glossary
    …
skill         to-loop@9b1dd09                   // NEW field: which to-loop version wrote this loop
run                                             // NEW section: the procedure, written by to-loop
    1. Read this file, then `workflow show @epic.V3 --tree`.
    2. Re-create the review cron if it is missing (hourly at :07, with the prompt in cadence).
    3. Take `workflow next --epic V3`; build it with a lead and its sidecars; review every checkpoint.
    4. Add work only with to-epic and to-task; append a note for every ruling, call or stop.
    (The rest of the run rules: agents and delegation, decisions and authority, review and convergence,
    workspace and shell, as v1's "How the run works", adjusted by `instructions`.)
instructions                                    // NEW section: the user's per-project rules, prose with links
    Opus reviews own 4 Haiku sidecars at effort high (the user, 2026-11-08).
    Production code is built from Specs written with to-design; see @spec.Turn.
cadence                                         // NEW section
    Review every 60 minutes on the latest checkpoint; silent when idle.
stops                                           // NEW section
    Weekly usage 95%. A large public API change. A guarantee change.
note 2026-11-09T03:15:00Z                       // NEW entry: timestamp, plain-text body, appended last
    The user: "the plans will be so massive … just keep going". Phase 2 runs without a stop.
note 2026-11-09T04:02:00Z
    Call for the user's read: the per-record reset narrows Q1 (@task.V3.P1.T7). Reverse: one rule.
```

- **Order is fixed:** contract fields, then `skill`/`run`/`instructions`/`cadence`/`stops`, then notes. The formatter
  keeps it, so the contract reads first and history grows at the end.
- **Starting an orchestrator** is one line: "run the loop in `workflow/tasks/V3/epic.task`". Everything it needs is
  in the file.
- **Links are checked everywhere:** any `@plan`, `@spec`, `@task` or `@epic` in any section or note is resolved by
  `workflow check`.
- **Notes are append-only.** A correction is a new note linking the old one. Per-task notes stay Task comments.
- **If notes grow too long,** moving old ones out (to git, or an archive) is a mechanical change later.

## The two skills

- **`to-epic`** (v1's renamed `roadmap`, narrowed to the task list). It writes the Epic's contract, phases and Tasks:
  every Task through `to-task` with v1's five-line block (misfire, gates, budget, blocking, reviews), plus the
  pre-planning (classes, gates, authority, budget, cold read, approval).
- **`to-loop`** (the flagship entry point). It writes the Epic's `skill`, `run`, `instructions`, `cadence` and
  `stops` from the user and its template, and runs nothing. Its template holds v1's 17 run rules and the review cron;
  `to-loop` writes them into each Epic's `run` section, adjusted by the user's instructions.
- **No runner skill.** An orchestrator is pointed at the Epic file and follows its `run` section. Work it adds goes
  through `to-epic`/`to-task`, as `run` says.
- **The copy is intended.** Each Epic holds its own copy of the run rules. v1 counted copies as drift; here the Epic
  is the single source for its own run, and `to-loop` is only the template that wrote it, pinned by `skill`.
  Improving `to-loop` later changes a running loop only if it is re-applied; local changes go into the Epic as
  instruction edits and notes.
- **The `workflow` router** points at `to-loop` for long work.

## spec-lang changes (proposed)

- **W1. Links checked in all prose.** Today `workflow check` passes a dangling `@plan.Runtime.O99` written in plan
  text (found in the flow-state v3 run, 2026-11-09). Do this first, on its own.
- **W2. The Epic's loop fields:** `skill`, `run`, `instructions`, `cadence`, `stops`, and `note` entries (timestamp +
  prose), in that order, validated by `workflow check`.
- **W3. Phase `description` and comments** (v1's S1).
- **Fix first:** the formatter joins two words when it re-wraps a line with no trailing space (found 2026-11-09).
  Notes are long prose.
- **Later, only if needed:** `workflow status @epic.V3` and `workflow log @epic.V3` (Epic notes and Task comments in
  time order).

Dropped from v2: the `.workstream` artifact and its `epic`/`status` fields, v2's Q1 (file name) and Q2 (glossary).

## Open questions

**Q1. When to convert flow-state's v3 roadmap.**
- A (recommended): after W1 and W2 ship, between two builder checkpoints, cold-read against v1's mapping table.
- B: now, by hand, with W2's syntax checked later.

## Risks

- **The Epic file grows during a run** (v3's log was about 260 lines). That's fine for reading, since the contract
  comes first; if it hurts, move old notes out.
- **Agents slip on syntax.** Every brief says how to add a note (the CLI, or Edit then `workflow format`), and check
  runs after each note.
