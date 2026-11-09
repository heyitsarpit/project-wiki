# Proposal: `to-epic` and `to-loop`, a roadmap as an Epic that carries its own loop

Status: proposed, 2026-11-08; revised 2026-11-09 to fold in proposals 2 and 3 (deleted; their text is at spec-lang
commit `e46fac8`). Items the user decided are marked **decided**; everything else is proposed.
Touches: the `roadmap` skill (split into `to-epic` and `to-loop`), `to-task`, `policy-delegation` (deleted; its
content moves into `to-loop`), `policy-testing` (one rule added), the skills that apply `policy-delegation`, and
spec-lang's Epic and phase schema.
Prior art: the v3 run at `/Users/arpit/Developer/flow-state/workflow/roadmaps/v3-production/` (`roadmap.md`, about
700 lines; `progress.md`, about 600 lines), built from suite commit `9b1dd09`.

## Decided (the user, 2026-11-09)

1. **Two skills.** A roadmap is both a task list and "a flexible loop with per project user instructions and lots of
   notes from ai and human all while things are being built". Both stay. `to-epic` writes the task list; `to-loop`
   writes the loop and is the flagship entry point ("to-loop is fine"; "workstream" was dropped as ill-defined).
2. **The loop is self-describing.** "The instructions for running the loop will be built into the loop itself, so a
   new orchestrator will be pointed to the local epic file … and told to run it." There is no runner skill.
3. **The loop lives in the Epic file.** Not a new folder, not a separate artifact, not a `.task` Task.
4. **It is spec-lang, not plain Markdown:** "this is meant to be a wiki style facilitation language and links are
   very important." Links in it are checked.
5. **Notes are plain text** ("keep things simple for now"): a timestamp and a prose body.
6. **The Epic keeps its name.** "Renaming epic is too much work for now."
7. **The run policies are inlined in the loop skill:** the review cron, delegation and the other run rules live in
   `to-loop`'s template and are written into each Epic, not spread across other policy skills.
8. **`policy-delegation` is deleted; `policy-testing` stays separate.** "Delegation inlined will write the lead +
   sidecar behaviour we want." The models depend on the harness: "for claude it will be opus + haiku, for codex it
   will be sol + luna. The agent will decide based on harness and let the user know."
9. **Skills that delegate outside a loop apply `to-loop`'s Delegation section directly** (Q2: "Q2 a"), through
   `metadata.applies`, so there is one source and a loop's Epic gets a copy.
10. **`policy-delegation` comes back, slim** (the user, 2026-11-09, "accepted"; amends items 8 and 9). It holds the
    lead and sidecar behaviour, split into coding and reviews, as "just a couple of tables, not much prose": models by
    harness, a Coding table (lead, coder, runner, reviewer), a Reviews table (angles, two sidecars on code quality, the
    rubber-stamp check), and a few lines on briefs, write scopes and routing failures. `to-loop` keeps only the
    loop-specific rules and points to it; skills that delegate apply `policy-delegation`, not `to-loop`.
11. **A new `policy-verification`** describes the procedure for building and maintaining verification targets,
    generic and flexible in what it produces; `principle-design-for-verification` stays as is (the user, 2026-11-09,
    Q1 A); the coverage record lives in the Plan's Verification targets when Workflow records are used (Q2 A).
13. **The vocabulary and policy review is accepted** (the user, 2026-11-09: "all your skill suite changes are
    accepted"): the terms in `skills/suites/workflow-terms-review.md` (verification suite vs target, mutant and
    killed, test oracle, test double, reference model, walking skeleton, revision, exit and acceptance criteria,
    prototype, failure limit, convergence threshold, usage reserve, survey before adding, false pass); Q1 A unit
    tests stay policy-testing's call; Q2 A small public API changes are the orchestrator's, public entry-point names
    and large changes the user's; Q3 A the Epic links `skill:to-loop#rules` at the pinned revision instead of copying
    the rules (this revises item 2's copy); Q4 A policy-records adopts the `Decision (agent|user, date)` convention
    and gains the Epic record type; one shared Terms list.
14. **No link limits; coverage records are prose** (the user, 2026-11-09): any object may link any object (the rules
    that a Plan may not link a Spec or a Task are removed); the coverage record is a prose convention in the Plan's
    verification entries, not typed fields; the typed-fields proposal was rejected and deleted.
15. **to-loop is the entry point; Plans come before Epics** (the user, 2026-11-09): to-loop checks, in order, for the
    user's intent (if unclear it recommends skill:interview), a Plan (if none, skill:playbook-plan first, when needed),
    an Epic (skill:to-epic, written from the Plan), and then writes the loop. It recommends the missing step and stops
    (one hop). `policy-delegation` keeps its SKILL.md and drops its references; briefs, parallel slices and pause
    become one-line rules in the skill.
12. **Three phase classes:** verifiable, not readily verifiable (split: build and prove the target, then the work),
    non-verifiable (judgment); a confirmed one-page summary before anything is written (the user, 2026-11-09).

## Problem

A roadmap today is two Markdown files beside the Workflow records, not part of them.

- `roadmap.md` mixes the contract with its history: runner rules copied word for word from the skill, rounds of
  "Decisions about this run", replaced text kept inline, and one long merged Agents paragraph. Copies have drifted:
  rules edited in both places.
- `progress.md` mixes a dashboard (Resume, queue) with per-task detail, "Calls for the user's read" sections, and a
  log whose lines grow into paragraphs.
- The queue is stored by hand, although Workflow can derive it from Tasks (`workflow next`). That breaks "store
  facts, derive views".
- Per-task notes have no home, so they spread across `progress.md` and each round's `STATUS.md`.
- The roadmap skill and `to-task` never meet; queue items are written freehand.

Goal: pretty and simple files, the roadmap skill's pre-planning kept, the loop and its notes kept, per-task notes,
and no feature lost.

## What Workflow records accept today

Probed on 2026-11-08 with the installed `workflow` CLI in a scratch repository.

| Record | Fields | Notes | Statuses |
| --- | --- | --- | --- |
| Epic (`workflow/tasks/EPIC/epic.task`) | `title`, `status`, `description` | no `comment` | draft, active, archived |
| Phase (`workflow/tasks/EPIC/P0.task`) | `title` | no `description`, no `comment` | none |
| Task (inside a phase file) | `title`, `status`, `priority`, `labels`, `description`, `acceptance`, `derives_from`, `satisfies`, `blocked_by`, `parent` | many timestamped `comment` entries | open, in_progress, review, done, tombstone |

- Descriptions and comments take Markdown; headings, tables and lists survive `format --write` and `check`.
- Labels must be bare identifiers.
- `workflow next` only picks `open` Tasks.
- `workflow check` passes a dangling `@plan.X.O99` written in prose (found in the v3 run, 2026-11-09).
- `workflow format` joins two words when it re-wraps a line with no trailing space (found 2026-11-09).

## Shape

```text
workflow/tasks/V3/
  epic.task       the Epic: its contract, then its loop, then notes      // existing file
  P0.task …       phases, Tasks, Task comments                           // existing
```

`roadmap.md`, `progress.md` and `workflow/roadmaps/` go away.

### The Epic, with its loop

Keyword marks: **NEW**, existing, user-defined.

```text
epic V3                                         // existing; user-defined: V3
title         Flow State v3 production          // existing
status        active                            // existing: draft, active, archived ("active" = the loop runs)
description                                     // existing: goal, stages, authority, phase cards, glossary
    …
skill         to-loop@9b1dd09                   // NEW field: which to-loop version wrote this loop
run                                             // NEW section: the procedure, written by to-loop from its template
    1. Read this file, then `workflow show @epic.V3 --tree`.
    2. Re-create the review cron if it is missing (cadence says how).
    3. Take `workflow next --epic V3`; build it with a lead and its sidecars; review every checkpoint.
    4. Add work only with to-epic and to-task; append a note for every ruling, call or stop.
    … the rest of to-loop's template (below), as adjusted by instructions.
instructions                                    // NEW section: the user's per-project rules, prose with links
    Opus reviews own 4 Haiku sidecars at effort high (the user, 2026-11-08).
    Production code is built from Specs written with to-design; see @spec.Turn.
cadence                                         // NEW section
    Review every 60 minutes on the latest checkpoint: cron `7 * * * *`, prompt …, silent when idle.
stops                                           // NEW section
    Weekly usage 95%. A large public API change. A guarantee change.
note 2026-11-09T03:15:00Z                       // NEW entry: timestamp, plain-text body, appended last
    The user: "the plans will be so massive … just keep going". Phase 2 runs without a stop.
note 2026-11-09T04:02:00Z
    Call for the user's read: the per-record reset narrows Q1 (@task.V3.P1.T7). Reverse: one rule.
```

- **Order is fixed:** contract fields, then `skill`/`run`/`instructions`/`cadence`/`stops`, then notes. The formatter
  keeps it, so the contract reads first and history grows at the end. If notes grow too long, moving old ones out is
  a mechanical change later.
- **Links are checked everywhere:** any `@plan`, `@spec`, `@task` or `@epic` in any section or note.
- **Notes are append-only.** A correction is a new note linking the old one. Per-task notes stay Task comments.
- **Starting an orchestrator** is one line: "run the loop in `workflow/tasks/V3/epic.task`".

### One queue item, before and after

Before: `progress.md`, queue item 0 plus change proposal CP1, about 40 lines of prose in two places. After, in
`P0.task`:

```text
    T0
        title        Harness speed pass
        status       in_progress
        priority     high
        labels       [performance]
        description
            The gates run much faster with exactly the same checks. Workload: round 14's
            gates on this MacBook, baseline in this Task's first comment.
            Source: the user, Q3 A and Q4 A, 2026-11-08.
            Steps: 1 ledger memo and linear viewOf; 2 canon cache; 3 hash skip;
            4 gate concurrency. Each step is profiled before and after.
            May change: prototypes/conformance/**, prototypes/round-14/**.

            Misfire: a speedup that skips work → caught by byte-identical outputs, lies
            still red, and check-benchmark comparing the work done.
            Gates: suite and lock, falsify parts, lifetime-falsify, mutate-one, graph gate.
            Budget: 2 builder rounds.
            Blocking: any changed expected result or guarantee.
        acceptance
            Suite in one process ≤ 15 s; peak RSS per suite process ≤ 600 MB; fast loop
            ≤ 30 s; final-commit gates ≤ 10 min at 8 in parallel. Every verdict and output
            byte-identical. check-benchmark by another agent passes.
        comment 2026-11-08T01:00:00Z
            Baseline (serial, idle machine): suite 65 s, 1.7 GB; mutate-one 206 s; ...
```

### Where every part of today's two files goes

| Today | After | Kept, moved or dropped |
| --- | --- | --- |
| Header: status, version, goal, built-from | Epic `title`, `status`, `skill`, top of `description` | moved |
| The user's constraints | Epic `instructions`, each with its source | moved |
| Glossary | Epic description, last section | moved |
| Stops and the review queue | Epic `stops`; calls for the user's read are notes | moved |
| How to run, and the Resume block | Epic `run` | moved, shorter |
| Stages table | Epic description | moved |
| Phase cards | the phase record (W3); until then, a section per phase in the Epic description | moved |
| Authority | Epic description | moved |
| Agents and Budget | Epic `run` (from the template) and `instructions` (this project's values) | merged |
| Review timing and the session cron | Epic `cadence`: the cron expression, prompt and quiet rule | moved, made explicit |
| Decisions about this run | notes (new ones); git history (old ones) | moved |
| Amendments | a note each: date, judge, change, commit id; `instructions` edited to match | moved, shorter |
| Runner rules, copied | Epic `run`, written by `to-loop` from its template: the one source for this run | kept, intended |
| Replaced text kept inline | git history, linked from the note's commit id | dropped from the file |
| Phases checklist | derived: `workflow show @epic.V3 --tree` | dropped, derived |
| Queue and next action | derived: `workflow next --epic V3` | dropped, derived |
| Per-task notes, results, timings | that Task's comments | moved |
| Change proposals | the new Task itself, with its source, judge and state in the description | merged |
| Failure ledger | a comment on the failing part's Task, plus a note | moved |
| Calls for the user's read | notes that start "Call for the user's read", linking what they're about | moved |
| Agents running, usage | notes, as they change | moved |
| Log | notes plus git log (builders commit each checkpoint) | moved |

## The skills

- **`to-epic`** (from today's `roadmap`, narrowed to the task list). It writes the Epic's contract, phases and Tasks:
  every Task through `to-task`, ending with the five-line block (misfire, gates, budget, blocking, reviews), the class
  as a label. It keeps the roadmap skill's pre-planning: read, show the shape, choose classes and packages, misfires,
  gates, authority, budget, cold read, approval. "Approved" is `status active`, with the user's words in a note.
- **`to-loop`** (the flagship entry point). It writes the Epic's `skill`, `run`, `instructions`, `cadence` and
  `stops` from the user and its template, and runs nothing. An orchestrator is pointed at the Epic file and follows
  `run`.
- **The copy is intended.** Each Epic holds its own copy of the run rules: the Epic is the single source for its own
  run, and `to-loop` is only the template that wrote it, pinned by `skill`. Improving `to-loop` changes a running loop
  only if it is re-applied; local changes go into `instructions` and notes.
- **The `workflow` router** points at `to-loop` for long work.

## `to-loop`'s template: what every Epic's `run` carries

These are the rules the user set during the v3 run (v3 roadmap amendments 4-13 and session instructions). Where a rule
names a number, the Epic's `instructions` or `cadence` holds this project's value.

### The review cron

1. **One cron, hourly, at an off minute** (v3: `7 * * * *`, Claude Code's session cron). Its prompt is the whole
   review procedure: check for a builder checkpoint newer than the last noted review; if there is one, start one
   independent Opus reviewer that owns 4 Haiku sidecars; if the builder has stalled (no commit and no status change
   for 70 minutes, or its agent is gone), resume or replace it; stop at the usage reserve.
2. **Silent when idle.** A wake that finds nothing writes no note and sends no message. The user called per-wake
   log lines noise; only a started review or a stall is noted.
3. **Not the main signal.** Builders and reviewers report when they finish, which wakes the orchestrator anyway. The
   cron is the fallback that keeps the review cadence and catches a hung agent. A review already covering the new
   checkpoint (an audit, a close-out) counts as that hour's review.
4. **It does not survive a restart.** A session cron lives only in its session (and expires after 7 days), so `run`
   step 2 re-creates it, and a stopped builder is resumed by message (its transcript is kept), not restarted.
5. **Keep the machine awake** for an overnight run; a closed lid still sleeps, so the hand-off to the user says so.
6. **Spelled out in `cadence`:** the expression, the exact prompt and the quiet rule, so a fresh orchestrator
   re-creates the same cron. Changing the interval is an `instructions` change with a note.

Open: a durable scheduled task would survive restarts but runs outside the session that owns the builder; the
session cron plus the resume step is simpler and has worked.

### Delegation: leads and sidecars

This section replaces `policy-delegation`. Two roles, named by what they do, with the models chosen by harness:

| Harness | Lead (designs, judges, commits) | Sidecar (bounded, cheap, parallel) |
| --- | --- | --- |
| Claude Code | Opus | Haiku |
| Codex | Sol | Luna |

The orchestrator detects its harness, picks the pair, and tells the user which pair it chose (and writes it into the
Epic's `instructions`). If neither is available, it uses the best and cheapest models the harness offers, and says so.

7. **Lead reviews come with sidecars.** Every review, research or survey task given to a lead launches with 4
   sidecars at once, each attacking the same problem from a different named angle (for a code review: soundness of
   each change, equivalence of a rewrite, concurrency and shared state, purity and determinism; for production code,
   add code quality). Sidecars are read-only there, run no gates or benchmarks, and return findings with file:line
   evidence, never verdicts.
8. **The lead owns its sidecars.** It starts them and receives their findings; it returns one combined report to the
   orchestrator, naming the findings it used or rejected and why. Sidecars never report to the orchestrator. The user:
   "sidecars should report the owner opus, not to you. that just pollutes your context."
9. **The lead judges every sidecar result.** It never accepts a result on the sidecar's word: it reads every line of
   sidecar code against the text it cites, re-runs each check itself, confirms a wrong implementation fails by the
   expected assertion for the expected reason, and verifies each finding. It logs every result as accepted, changed
   or rejected, with why. Reviews check that log; one where everything is "accepted as is" is a warning sign.
10. **Effort levels.** Sidecars always run at effort high. Building leads run medium, every third build round high.
    Reviewing leads run high, as the fixed measure.
11. **Builders are leads.** A building lead reviews the requirements, builds a strategy, cuts mini tasks and hands
    bounded ones to up to 4 sidecars at once: coders (a disjoint file each, with an acceptance check), runners (gates,
    searches, traces; they report, never fix) and reviewers (one diff against one rule; one on every oracle, harness
    or runtime change). The lead owns the design, integrates, reads every diff, and alone commits. Sidecars never edit
    the design, plans, expected results or locks.
12. **Research fan-out.** For reconciliation and merge work, up to 4 sidecars read and return tables of locations
    and matches, never verdicts; one lead judges from the tables and the text.
13. **One builder at a time; serial work.** One building lead always busy on the queue, one review per cadence, one
    close-out review when an area finishes.
14. **Briefs stand alone** (from `policy-delegation`). Every agent starts with fresh context and a brief holding the
    goal, scope and write paths, input paths (Plans, Tasks, Specs; never summaries), method skill paths resolved by
    the delegator (the installed copy, plus each skill's `metadata.applies`), acceptance and checks, budget, open
    questions, and what to return. The agent reads every listed file first and reports any it couldn't read.
15. **Write scopes never overlap.** One owner per artifact, branch or Git operation; checks that rebuild the same
    output share a scope and run serially; uncommitted work is preserved. To take over assigned work, stop that agent
    first and note the reassignment.
16. **Consume results from evidence.** Within a minute of starting an agent, confirm it is producing activity; after
    that, compare progress with what the brief expected, not elapsed time. Require PASS, ISSUES or BLOCKED with
    evidence (changed paths, revision, checks run). Ask once for missing evidence; then record the gap. Run the
    checks again on the integrated version. After a restart, recover the records and the agents' real state; never
    assume a saved agent id is still live.
17. **Route failures:** a missing tool or model → the user; a product defect → its author; a contract or design gap
    → the Spec or plan owner; an evidence gap → the checker; an authority conflict → the user. Before retrying,
    name the diagnosed cause and what changes. Without delegation, work serially and keep required independent
    checks open.

### Decisions and authority

18. **Small public API changes are the orchestrator's.** A flag, a default, a member's name, where an option sits:
    decided and noted for the user's read. Large changes stay the user's: a new concept, a change to how app code is
    structured, removing a feature, anything touching many call sites. When in doubt, it is large.
19. **Delegated calls are noted as delegated,** quoting the delegation. The orchestrator stops only for what the user
    kept.
20. **Calls for the user's read are complete:** each has the call, its reason, its evidence and how to reverse it.
    An independent check reviews the list at each stage's close; a call that narrows the user's own decision comes
    first.
21. **A builder may decline a ruling that breaks a decided rule,** with the evidence; the orchestrator then rules
    again (v3: a lane re-keying ruling that would have made legal what the design forbids).

### Review, convergence and testing

22. **Converge on the third review in a row** that finds the same root-cause class in the same part
    (`policy-convergence`). Before that, patch. Minor findings with different causes never count.
23. **Adversarial re-audit before an area is settled.** Each new area's test slice gets a four-angle audit by an Opus
    auditor lead that did not build it, owning 4 sidecars, one per angle of `policy-testing`'s "Audit a suite"
    (which stays a separate skill and gains this rule): the auditor writes its own wrong implementations and lies from
    the requirements, never from the builder's code; each must be caught by a named check. Stop re-auditing when each
    audit finds fewer, narrower combination gaps; carry the rest to the production suite.
24. **Cited checks must still apply.** A Spec or audit that names a wrong implementation checks that its edit still
    applies to today's code; a citation that no longer applies can't fail (v3 found 8).
25. **Prototype harnesses are throwaway.** Fix one only where it would give a wrong verdict today; carry the rest to
    the production rewrite; spend review effort on the runtime and the design.
26. **A prototype's purpose is findings:** requirements found, wrong assumptions cleared, decisions finalised. Every
    round returns "Findings for the design".

### Changing the work

27. **Every new item goes through the skills:** `to-epic` for phases, `to-task` for Tasks with the five-line block,
    then a cold read of the item on its own.
28. **Specs just in time.** Write Specs only for what is about to be built; later areas get theirs when their phase
    starts. Every Spec is a guide, revised whenever building shows it wrong, with the change and why logged.
29. **Delete what is absorbed.** A proposal, design or record that has been merged, accepted or rejected is deleted,
    with the last commit that holds it noted; only deferred and open items stay.
30. **Trial a new method before adopting it:** once, on one task, with its time and rework noted; the user adopts it
    or leaves the call to the orchestrator after seeing the numbers.

### Workspace and shell

31. **No worktrees when work is serial.** Builders work in the main checkout on the run's branch, commit only with
    explicit paths, and never use `git stash`.
32. **Every command is bounded:** a time limit on each shell command, stdin fed, and files created and edited only
    with the Write and Edit tools. Every brief repeats it and every report states any slip.
33. **Kill only your own processes,** by exact pid, after checking the parent chain.

## spec-lang changes

- **W1. Links checked in all prose,** in every artifact. Do this first, on its own.
- **W2. The Epic's loop fields:** `skill`, `run`, `instructions`, `cadence`, `stops`, and `note` entries (timestamp
  plus prose), in that order, validated by `workflow check`.
- **W3. Phase `description` and comments,** so the phase card sits with its phase.
- **Fix first:** the formatter's word-joining on re-wrap. Notes are long prose.
- **Later, only if needed:** `workflow status @epic.V3` (active Task, ready queue, last notes) and `workflow log
  @epic.V3` (notes and Task comments in time order).

Not taken (from earlier drafts): a separate `.workstream` artifact; renaming Epic; a `run` record type; typed phase
fields (`class`, `budget`); Epic comments as a separate feature; one Task per call for the user's read; keeping
`policy-delegation` (deleted; its content is the template's "Delegation" section).

## Skill changes outside spec-lang

- **Delete `policy-delegation`** and its references folder; its brief template, fan-out and pause procedures move
  under `to-loop`'s references.
- **`policy-testing`** stays separate and gains rule 23's auditor rule in "Audit a suite".
- **The 19 skills that apply `policy-delegation`** (the playbooks, `setup-workflow`, `workflow`, `eval`, `DESIGN.md`,
  `ONBOARDING.md`) are updated: see Q2.

## Open questions

**Q1. When to convert flow-state's v3 roadmap.**
- A (recommended): after W1 and W2 ship, between two builder checkpoints, cold-read against the mapping table.
- B: now, by hand, with W2's syntax checked later.

Q2 is decided (item 9).

## Risks

- **The Epic file grows during a run** (v3's log reached about 600 lines). The contract comes first; move old notes
  out if it hurts.
- **Agents slip on syntax.** Every brief says how to add a note (the CLI, or Edit then `workflow format`), and
  `check` runs after each note.
- **`derives_from` points at Plans.** Tasks written before their plans exist name their source decision in the
  description and get linked later.
- **Migration mid-run must lose nothing:** convert between builder checkpoints and cold-read against the table.
- **Other projects** with a `workflow/roadmaps/` folder need the same conversion; today only flow-state has one.
