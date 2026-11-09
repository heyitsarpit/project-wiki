# Build notes: to-epic and wiki proposals

Decisions made while building `design/to-epic-proposal.md` (W1-W3 and the skill changes) and
`design/wiki-proposal.md` (L1-L5) that neither proposal settled. Each is the builder's call
unless marked as the user's; all are open to reversal.

## Formatter fix

- **A titled heading continued without a trailing space joins with one space**, instead of
  gluing the words. Why: the author meant one title; a hard break would turn the continuation
  into an unknown field. The same uncued join no longer swallows an aligned field-shaped line
  (`word  value`), which fixed the pre-existing `blocked-by` alias test.

## W1, prose links (later the L1 link index)

- **Prose is every free-text field:** titles, Plan goals and object text, Epic description, loop
  sections and notes, phase description and comments, Task description, acceptance, comments and
  deletion reason, and Spec lines whose value is not a pure reference or reference array (those
  stay with the Spec validator, so nothing is reported twice). Fenced code and inline code spans
  are not prose.
- **`@epic.ID` and `@spec.ID` are valid prose links**, though relationship fields never use them.
- **A token with a `@plan.`, `@spec.`, `@task.` or `@epic.` prefix that does not parse is
  `MALFORMED_PROSE_REFERENCE`** (for example `@task.V3.P1.T7`); other `@words` are not links.
  A bare local id is a link only where it can bind (`@T7` in an Epic's files, `@O2` in its Plan).
- **Diagnostics point at the owning record's line** (the Task, comment, note, section heading),
  because models keep folded text, not physical lines.
- **Renames rewrite prose links** (Plan, Plan object, Epic, Task). Why: a rename that leaves
  dangling links would now be refused by check, and links are links.
- **Full check only.** The editor's incremental validator does not report prose, code or skill
  links; mutating commands check record links but leave code and skill links (filesystem) to
  `workflow check`.

## W2, the Epic's loop

- **Model:** optional `skill`, `run`, `instructions`, `cadence`, `stops` strings and an optional
  `notes` array; absent fields stay absent, so existing Epics keep their JSON shape.
- **Order is checked, not rewritten:** `EPIC_FIELD_ORDER` when a field comes before one of a lower
  rank; the formatter keeps authored order, as it already did for Epic fields. Contract fields keep
  any order among themselves.
- **`skill` must be `NAME@REVISION`** (`EPIC_SKILL`).
- **Notes:** `note <timestamp>` with a single space (as in the proposal), a non-empty body
  (`EPIC_NOTE_EMPTY`), a valid UTC-offset timestamp, and timestamps that never decrease
  (`EPIC_NOTE_ORDER`), because notes are append-only.
- **CLI:** `workflow edit @epic.ID` sets `skill` and the four sections (`--set` or `--file`) and
  appends a note (`--set note=TS --file note=PATH`); a missing field is inserted before the first
  field of a later rank, so an edit never breaks the order. `workflow show --json` includes them.
- **Editor:** the TextMate grammar treats `run`, `instructions`, `cadence`, `stops` as text blocks
  and `note` like `comment`; indentation rules follow. The VS Code extension tests were not run.

## W3, phase card

- **Order `title`, `description`, `comment`s, `tasks`**, checked (`PHASE_FIELD_ORDER`). Phase
  comments behave like Task comments: no timestamp-order rule.
- **CLI:** `workflow edit @phase.EPIC.Pn` replaces or inserts the description and appends a comment
  before `tasks`, leaving Task records byte for byte.

## Skills (uncommitted in the skills repository, for the user's read)

- **Skill references** were first a convention, `skill:NAME` (the user, 2026-11-09), then a link
  (wiki L4, the user's decision 6 and 9). New and rewritten skill text uses `skill:NAME`; older
  text keeps backticks. The suite validator checks every `skill:NAME` names a live package.
- **`metadata.applies` may name `to-loop`** (Q2 A): the validator allows one standard-owning
  procedure, `to-loop`, besides principles and policies, and rejects self-application.
- **Entry points are `workflow`, `to-epic`, `to-loop`**, all with implicit invocation, as
  `roadmap` had. `roadmap` and `policy-delegation` are added to `RETIRED`.
- **Models:** an explicit request wins, then `setup-workflow`'s recorded preferences, then the
  harness pair (Opus/Haiku, Sol/Luna).
- **Runner rules not among the 33** (never weaken a check, gates that can fail, fix the last
  findings first, audit before done, act within authority, stop conditions) are kept as the
  template's `run` steps, not dropped.
- **Template text lines sit at one indentation:** the formatter flattens hanging indents inside
  text blocks, so the template is written in canonical form.
- **Class labels:** `small-ticket`, `performance`, `readily-verifiable`, `not-readily-verifiable`,
  `judgment`.
- **Approval** is `status draft` until the user approves, then `active` with the user's words in
  a note.
- **Calls for the user's read** use the L2 decision convention, so `workflow status` finds them.
- **A roadmap folder converts** by the proposal's mapping table, kept as to-epic's reference.

## Wiki L1-L5

- **One link index** (`src/workflow-links.ts`) covers relationship fields and prose; W1's
  diagnostics are now built on it. Backlinks are derived, never stored.
- **`workflow refs`:** any id, `code:` or `skill:` target. A whole `@spec.ID` keeps the existing
  typed incoming/outgoing protocol (`query.references`), and `--links` lists every link to it,
  so the protocol and its tests stay stable. A code or skill target without `#` also matches links
  into that file or skill. `--dangling` exits 1 when there are dangling links; `--orphans` is a
  report. Both run even when `workflow check` fails.
- **Orphans are strict:** any declared object (Plan, Plan object, Epic, Task, Spec, Spec object)
  that no link targets. Containment (a Task in its phase) is not a link, so most Tasks are orphans;
  flow-state reports 239. Narrow this if it proves noisy.
- **Code links** are `code:PATH[#TEXT]`, PATH relative to the repository root and refused outside
  it; TEXT is a plain substring of the file. Paths use `[A-Za-z0-9_./-]`; no spaces.
- **Project config** is `workflow/config.json`, decoded with Effect Schema:
  `{"skills": {"roots": [...]}}`, roots relative or absolute, first match wins. A malformed file is
  `WORKFLOW_CONFIG`. With no roots, every skill link is dangling. `setup-workflow` writes it.
- **Skill headings** are linked by GitHub-style slug (`#audit-a-suite`).
- **`metadata.applies`** of every skill reached from a link (transitively) are links, reported at
  the skill file's path; a dangling one fails check.
- **`workflow status`** shows each Epic's status, `skill`, last three notes, decisions with
  `User's read: pending`, the ready queue (only when the repository checks clean), and counts of
  dangling links and orphans. Decisions are found by the L2 lead-in in prose; nothing checks them.
- **Not built:** `workflow search` (named in L2 as the read queue's query; `workflow status` covers
  it), and render (later, per the proposal).

## Checks

- `nub run test` on the starting commit had 14 failures (the commit `4b64d2b` notes the same on
  main). This work fixed two (the `blocked-by` alias test, and the stale `create plan` help
  expectation from `9d1b44e`) and added none. Twelve remain: the spec-reference migration family
  and the `link --help` test, which need their own investigation.
- `nub run check` (`vp check`) reports formatting issues in 54 files on the starting commit; files
  this work touched were formatted, and lint reports nothing in them.
