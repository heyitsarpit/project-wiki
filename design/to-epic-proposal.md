# Proposal: `to-epic`, a roadmap that lives in Workflow records

Status: proposed, 2026-11-08 (updated the same day with "How the run works", the run procedures the user set). Nothing here is decided. The user will decide on 2026-11-09.
Touches: the `roadmap` skill (renamed `to-epic`), `to-task`, the roadmap template, and spec-lang's
Epic and phase schema.
Prior art: the v3 run at `/Users/arpit/Developer/flow-state/workflow/roadmaps/v3-production/`
(`roadmap.md`, about 700 lines; `progress.md`, about 260 lines), built from suite commit `9b1dd09`.

## Problem

A roadmap today is two Markdown files beside the Workflow records, not part of them.

- `roadmap.md` mixes the contract with its history: runner rules copied word for word from the skill,
  five rounds of "Decisions about this run", replaced text kept inline, and one long merged Agents
  paragraph. Copies have already drifted: rule 4 (amendment 6) and rule 7 (amendment 4) were edited
  in both places.
- `progress.md` mixes a dashboard (Resume, queue) with per-task detail (a change proposal's whole
  card, gate timings, round notes), two "Calls for the user's read" sections, and a log whose lines
  grow into paragraphs. A phases checklist repeats the stages table.
- The queue is stored by hand, although Workflow can derive it from Tasks (`workflow next`). That
  breaks "store facts, derive views".
- Per-task notes have no home, so they spread across `progress.md` and each round's `STATUS.md`.
- The roadmap skill and `to-task` never meet. The roadmap says "Tasks are drafted with `to-task`"
  in a later phase, but every queue item before then is written freehand.

Goal: pretty and simple files, the roadmap skill's pre-planning kept, per-task notes, and no feature
lost.

## What Workflow records accept today

Probed on 2026-11-08 with the installed `workflow` CLI in a scratch repository.

| Record | Fields | Notes | Statuses |
| --- | --- | --- | --- |
| Epic (`workflow/tasks/EPIC/epic.task`) | `title`, `status`, `description` | no `comment` | draft, active, archived |
| Phase (`workflow/tasks/EPIC/P0.task`) | `title` | no `description`, no `comment` | none |
| Task (inside a phase file) | `title`, `status`, `priority`, `labels`, `description`, `acceptance`, `derives_from`, `satisfies`, `blocked_by`, `parent` | many timestamped `comment` entries | open, in_progress, review, done, tombstone |

- Descriptions and comments take Markdown: headings, tables and lists survive `format --write` and
  `check`.
- Labels must be bare identifiers: `performance` works, `class:performance` is refused.
- `workflow next` only picks `open` Tasks, so an `in_progress` or `review` Task never shows up as
  the next work.

## Proposed shape

```text
workflow/tasks/V3/
  epic.task     the roadmap's contract: goal, resume steps, constraints, stages, authority,
                running values, local rule changes, amendments, glossary
  P0.task       phase 0: its card, then its Tasks (one per queue item), notes as comments
  P1.task ...
```

`roadmap.md` and `progress.md` go away. `workflow/roadmaps/` goes away.

### Before and after: one queue item

Before: `progress.md`, queue item 0 plus change proposal CP1, about 40 lines of prose in two
places.

After, in `P0.task`:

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
            Evidence: this Task's comments; round-14/STATUS.md "Speed pass".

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
| Header: status, version, goal, built-from | Epic `title`, `status`, top of `description` | moved |
| The user's constraints (a list) | Epic description, one table: constraint, source, scope | moved |
| Glossary | Epic description, last section | moved |
| Stops and the review queue | Epic description, "Stops" section | moved |
| How to run, and the Resume block | Epic description, first section: `workflow show @epic.V3 --tree`, then `workflow next --epic V3`, then read that Task's comments | moved, shorter |
| Stages table | Epic description | moved |
| Phase cards (class, goal, verified by, gates, iteration, done when, misfire, budget, blocking, reviews) | the phase record (needs S1 below); until then, a section per phase in the Epic description | moved |
| Authority | Epic description | moved |
| Agents and Budget | Epic description, one "Running" section | merged |
| Review timing (runner rule 9), and the session cron the runner set up by hand | Epic "Running" section: the review cron's expression, prompt and quiet rule; the resume steps re-create it | moved, made explicit |
| Decisions about this run (rounds 1-5) | git history; the Epic states only the current rule | dropped from the file, kept in git |
| Amendments | Epic description, one line each: date, judge, change, commit id. The old text stays in git. | moved, shorter |
| Runner rules, copied | a pointer to the pinned `to-epic` skill, plus this roadmap's local changes only | dropped as a copy |
| Replaced text kept inline | git history, linked from the amendment's commit id | dropped from the file |
| Phases checklist | derived: `workflow show @epic.V3 --tree` | dropped, derived |
| Queue and next action | derived: `workflow next --epic V3` | dropped, derived |
| Per-task notes, results, timings | that Task's comments | moved |
| Change proposals | the new Task itself: its source, judge and state in the description | merged |
| Failure ledger | a comment on the failing part's Task, plus a table in the run-state record (Q3) | moved |
| Calls for the user's read | Q4 | moved |
| Agents running, usage | the run-state record (Q3) | moved |
| Log | git log (builders commit each checkpoint) plus Task comments | dropped as a file |
| Example app candidates | the phase 6 card, or a draft Task in P6 | moved |

## How the skills change

- **`roadmap` becomes `to-epic`.** It still does everything section 2 of today's skill does: read,
  show the shape, choose classes and packages, misfires, gates, authority, budget, agents, runner,
  stops, cold read, approval. Its output is an Epic with phases, written with the `workflow` CLI,
  instead of two Markdown files. "Approved" is `status active`, with the user's words in the
  amendments list.
- **Every item goes through `to-task`.** Amendment 6's rule ("build every new item with the roadmap
  skill") becomes: create the Task with `to-task`, and end its description with the five-line block
  (misfire, gates, budget, blocking, reviews). The class is a label.
- **Runner rules** live once, in `to-epic`. Rule 3 changes from "keep the run's state in
  `progress.md`" to "the Epic holds the contract, Tasks hold the work and its notes, the run-state
  record holds the dashboard". Rule 4 changes from "leave replaced text in place" to "the amendment
  line names the commit that holds the old text".
- **`workflow` (the router)** points at `to-epic` where it points at `roadmap` today.

## The review cron

Runner rule 9 says "before waiting on an agent, set a wake for its next review", but no roadmap says how. The v3
run worked one out (2026-11-08), and `to-epic` should write it into every Epic's "Running" section instead of
leaving it to each runner:

- **One cron, hourly, at an off minute** (v3: `7 * * * *`, Claude Code's session cron, `CronCreate`). Its prompt
  is the whole review procedure: check for a builder checkpoint newer than the last logged review; if there is one,
  start one Opus reviewer plus 4 Haiku sidecars (amendment 7); if the builder has stalled (no commit and no status
  change for 70 minutes, or its agent is gone), resume or replace it; stop at the usage reserve.
- **Silent when idle.** A wake that finds nothing writes no log line and sends no message. The user called the
  per-wake log lines noise; only a started review or a stall is recorded.
- **The cron is not the main signal.** Builders and reviewers report when they finish, which wakes the runner
  anyway. The cron is the fallback that keeps the 60-minute review cadence and catches a hung agent.
- **It does not survive a restart.** A session cron lives only in the session (and expires after 7 days). So the
  Epic's resume steps say: list the crons (`CronList`), re-create the review cron if it is missing, then resume
  any builder that stopped (its transcript is kept; send it a message rather than starting a fresh one).
- **Keep the machine awake.** An overnight run asks the app to keep the computer awake for the session; a closed
  lid still sleeps, so the hand-off to the user says so.
- **Spelled out in the Epic:** the cron expression, the exact prompt, and the quiet rule, so a fresh runner
  re-creates the same cron rather than inventing one. Changing the interval is a Running change (an amendment).

Open: whether a durable schedule (a scheduled task that survives restarts) should replace the session cron. It
would survive a restart, but it runs outside the session that owns the builder, so it would need to find and
message that session; the session cron plus the resume step is simpler and has worked.

## How the run works

These are rules the user set during the v3 run, on 2026-11-08 (v3 roadmap amendments 4-10 and session
instructions). Each is decided for v3. This proposal makes them part of `to-epic`'s runner rules, so every Epic
carries them instead of rediscovering them. Where a rule names a number, the Epic's "Running" section holds the
value.

### Agents and delegation

1. **Opus reviews come with Haiku sidecars** (amendment 7). Every review, research or survey task given to Opus
   launches with 4 Haiku sidecars at once, each attacking the same problem from a different named angle (for a code
   review: soundness of each change, equivalence of a rewrite, concurrency and shared state, purity and
   determinism). Sidecars are read-only, run no gates or benchmarks, and return findings with file:line evidence,
   never verdicts.
2. **The owner owns its sidecars.** The Opus agent that owns a task starts its own sidecars and receives their
   findings. It returns one combined report to the runner, naming the sidecar findings it used or rejected and why.
   Sidecars never report to the runner. The user: "sidecars should report the owner opus, not to you. that just
   pollutes your context."
3. **The owner judges every Haiku result.** It never accepts a result on the sidecar's word. It reads every line of
   sidecar code against the design text it quoted, re-runs each check itself, confirms a wrong runtime fails by the
   expected assertion for the expected reason, looks at a runner's failing line itself, and verifies each finding.
   It logs every result as accepted, changed or rejected, with why. Reviews check that log: a log where everything
   is "accepted as is" is a warning sign. The user: "i'm worried it will simply accept poor results from haiku
   without much scrutiny especially for coding."
4. **Effort levels.** Haiku agents always run at effort high (the user: "haiku agents should always be high").
   Opus builders run medium, with every third build round high. Opus reviewers run high, as the fixed measure.
5. **Builders lead sidecars in prototype work** (amendment 8, adopted after a one-task trial). The Opus builder
   reviews the requirements, builds a strategy, cuts mini tasks and hands bounded ones to up to 4 Haiku sidecars at
   once: coders (a disjoint file or function each, with an acceptance check), runners (gates, searches, traces; they
   report, never fix, and get the oracle code they check against) and reviewers (one diff against one rule; one on
   every oracle, harness or runtime change). The lead owns the design, integrates, reads every diff, and is the only
   one who commits. Sidecars never edit the design, the plans, expected results or the lock. The trial took 39
   minutes from plan to done, with 7 sidecars and no diff redone.
6. **Haiku research fan-out** (amendment 5). For reconciliation and plan-merge work, up to 4 Haiku agents read and
   return tables of locations and matches, never verdicts, while no builder runs. One Opus reviewer judges from the
   tables and the text.

### Decisions and authority

7. **Small public API changes are the runner's** (amendment 9). A flag, a default, a member's name, or where an
   option sits: the runner decides and records it for the user's read. Large changes stay the user's: a new
   concept, a change to how app code is structured, removing a feature, or anything touching many call sites. When
   in doubt, it is large. The user: "small stuff like the persist flag can be decided by you."
8. **Delegated calls are recorded as delegated.** When the user hands a class of decisions to the runner ("for the
   rest you decide what's correct"), each call made under it is recorded as the runner's, quoting the delegation.
   The runner stops only for what the user kept.

### Review, convergence and testing

9. **Converge on the third review in a row** (amendment 4). When the third review in a row finds the same
   root-cause class in the same part, stop patching and converge (`policy-convergence`). Before that, patch. Minor
   findings with different causes never count. The user: "let's fix it as 3 for now."
10. **Adversarial re-audit before an area is settled** (amendment 10). Each new prototype area's suite slice gets a
    four-angle audit (`policy-testing`) by an Opus auditor that did not build it, owning 4 Haiku sidecars, one per
    angle: harness bugs; false assumptions in fakes and cases; assumptions too narrow for a correct variation; and
    missing requirements a wrong runtime passes. The auditor writes its own wrong runtimes and lies from the proposal
    and the design text, never from the builder's code. Each must be caught by a named check. One that stays green
    is a gap the builder closes, and then the slice is re-audited. Evidence for the rule: builders' own wrong
    runtimes tend to confirm what they built (in round 14, 6 of 35 were weak).
11. **Prototype harnesses are throwaway.** Fix the harness only where it would give a wrong verdict today, and carry
    everything else to the production rewrite. Spend review effort on the runtime and the design. The user: "this
    harness is just a prototype btw, we are wasting time."
12. **A prototype's purpose is findings.** It proves the design by finding requirements, clearing up wrong
    assumptions and finalising decisions. Every round returns a "Findings for the design" list (missing
    requirements, wrong assumptions, decisions needed) and is judged by what it settles, not by code polish.

### Changing the roadmap

13. **Build every new item with the skill** (amendment 6). Any phase, Task or queue item added after approval is
    constructed by reading `to-epic` first and filling its card: class, pinned packages, goal, verification, done
    condition, likely misfire, gates, budget, and blocking stops and reviews. Then the item gets a cold read on its
    own. Here that is `to-task` plus the five-line block (see "How the skills change"). The user: "any new task
    added to a roadmap has to use the roadmap skill to construct it."
14. **Trial a new method before adopting it.** A new way of working runs once, on one task, with its time and rework
    logged. The user adopts it, or leaves the call to the runner, after seeing the numbers. The user: "use the
    second variant for one test only so we can judge well it worked and how long it took."

### Workspace and shell

15. **No worktrees when work is serial.** Builders work in the main checkout on the run's branch, commit only with
    explicit paths, and never use `git stash`, since the stash stack is shared with the user's own work. The user:
    "i don't think you need to be running in worktrees, the work is serial."
16. **Every command is bounded.** Each shell command gets a time limit (`perl -e 'alarm N; exec @ARGV' --` or the
    project's watchdog), stdin is fed (`</dev/null`), and files are created and edited only with the Write and Edit
    tools, never `sed -i` or `perl -pi`. Builders slipped on the last rule several times in v3, so every brief
    repeats it and every report states any slip.
17. **Kill only your own processes,** by exact pid, after checking the parent chain. Never stop the user's processes
    or anything by name.

### What changes in the skill

- `to-epic`'s runner rules gain items 1-17, written once. Rule 4's amendment paragraph already carries item 13.
- The Epic template's "Running" section gains slots for: effort levels per role, the sidecar limit (4), the
  convergence count (3), the audit angles, and the review cron (above).
- `policy-delegation` gains items 2, 3 and 5 as the general pattern: an owner delegates to cheaper agents, verifies
  every result, and returns one report.
- `policy-testing`'s "Audit a suite" gains item 10's rule that the auditor writes its own wrong implementations from
  the requirements, not from the builder's.

## What spec-lang could change

The user is ready to change spec-lang for this. Each change is separate and optional.

- **S1. Phase `description` and `comment`.** The phase card belongs to its phase; without this it
  sits in the Epic description, away from its Tasks.
- **S2. Epic `comment`.** A home for run state and the log, with no extra Task.
- **S3. Typed phase fields, checked by `workflow check`:** `class` (small-ticket, performance,
  readily-verifiable, not-readily-verifiable, judgment), `budget`, `stop_count`. This follows
  `principle-enforce-with-structure`: a phase with no class fails the check instead of a cold read
  missing it. Misfire, gates, done-when and stops stay prose, with `workflow lint` reporting a
  missing heading.
- **S4. A `workflow status @epic.V3` view:** the derived dashboard in one command. It shows the
  active Task and its last comment, the ready queue, Tasks in `review`, and blocked Tasks with why.
  It replaces reading `progress.md` first.
- **S5. A `workflow log @epic.V3` view:** every comment under the Epic in time order, so "what
  happened tonight" is one command.

## Open questions, for 2026-11-09

**Q1. Fold the roadmap into Workflow records?**
- A (recommended): yes, as mapped above. `roadmap.md`, `progress.md` and `workflow/roadmaps/` go.
- B: the Epic holds only the goal and resume steps; a slim `roadmap.md` keeps the contract.

**Q2. Which spec-lang changes?**
- A (recommended): S1, S2 and S4. Phase cards sit with their phase, the run has a home, and the
  dashboard is derived.
- B: A plus S3 and S5 (typed phase fields, a log view).
- C: none; use the Epic description and a standing Task as they are today.

**Q3. Where does run state live** (agents running, usage, the failure ledger table)?
- A (recommended, with S2): comments on the Epic, newest last.
- B (without S2): a standing Task `RUN` in `in_progress`, so `workflow next` skips it.
- C: a slim `progress.md`, about 20 lines.

**Q4. How are calls for the user's read kept?**
- A (recommended): one small Task per call in status `review`, labelled `userread`. The description
  holds the call, reason, evidence and how reversible it is; the user closes it (`done`) or
  overrules it in a comment. `workflow list task --status review` is the queue.
- B: one table in the run-state record.

**Q5. Name and scope.**
- A (recommended): rename `roadmap` to `to-epic`, beside `to-plan`, `to-spec` and `to-task`. Then
  rebuild the v3 roadmap from it as Epic `V3`, checked by a cold read that compares every row of the
  mapping table above.
- B: keep the name `roadmap` and change only its output.

## Risks

- **Editing the contract is heavier.** The Epic description is one field, replaced whole through
  the CLI or edited directly and then formatted. It changes only by amendment, so this is rare.
- **The chronological log is gone without S5.** Git log covers it, since builders commit each
  checkpoint.
- **`derives_from` points at Plans.** In v3 the Plans are stale until phase 2, so run Tasks name
  their source decision in the description and get linked in phase 2.
- **Migration.** Converting the running v3 roadmap mid-run must lose nothing: do it between
  builder checkpoints and cold-read it against the mapping table.
- **The suite's other users.** Any project with a `workflow/roadmaps/` folder needs the same
  conversion; today only flow-state has one.
