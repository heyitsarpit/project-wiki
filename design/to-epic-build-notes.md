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
- **Renames rewrite prose links** (Plan, Plan object, Epic, Task) in the library function
  `renameLogicalId`; the CLI has no rename command. Why: a rename that leaves dangling links
  would now be refused by check, and links are links.
- **Full check only.** The editor's incremental validator does not report prose, code or skill
  links; mutating commands check record links but leave code and skill links (filesystem) to
  `workflow check`.

## W2, the Epic's loop

- **Model:** optional `skill`, `run`, `instructions`, `cadence`, `stops` strings and an optional
  `notes` array; absent fields stay absent, so existing Epics keep their JSON shape.
- **Order is checked, not rewritten:** `EPIC_FIELD_ORDER` when a field comes before one of a lower
  rank; the formatter keeps authored order, as it already did for Epic fields. Contract fields keep
  any order among themselves.
- **`skill` must be `LIBRARY@REVISION`** (`EPIC_SKILL`); the Epic's pin is `workflow@<revision>`.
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
- **`metadata.applies` names only principles and policies, and never the skill itself** (the
  validator's `applies` rule). `metadata.uses` names procedures and only playbooks declare it.
  Skills that delegate apply `policy-delegation`, not `to-loop` (decided items 10 and 15). The
  earlier rule that let `applies` name `to-loop` (Q2 A, item 9) is superseded.
- **Entry points are `workflow`, `to-epic`, `to-loop`**, all with implicit invocation. `to-epic`
  keeps the value `roadmap` had (true). `to-loop` is true because the proposal makes it "the
  flagship entry point" (decided item 1), and the suite gives every entry point implicit
  invocation. `policy-delegation` was deleted, then returned slim (decided items 10 and 15); it is
  a policy, so its implicit invocation is false. `RETIRED` holds `roadmap` but not
  `policy-delegation`; its other names are `arena`, `attack-the-premise`, `automate-me`,
  `derive-guidance`, `design-for-performance`, `implement-task`, `issue-intake`, `orchestrate`,
  `restate-goals`, `teach`, `work-reduction` and `workflow-configuration`.
- **Models (review fix M1):** the harness pair (Opus/Haiku, Sol/Luna) applies by default. Only
  the user's explicit choice overrides it: in the request or the Epic's `instructions` first,
  then a `setup-workflow` Lead or Sidecar row the user set explicitly. The rows default to "the
  harness pair"; a default value (`the harness pair`, `inherit`) overrides nothing.
- **Runner rules not among the 33** (never weaken a check, gates that can fail, fix the last
  findings first, audit before done, act within authority, stop conditions) are kept as the
  template's `run` steps, not dropped.
- **Template text lines sit at one indentation:** the formatter flattens hanging indents inside
  text blocks, so the template is written in canonical form.
- **Class labels:** `verifiable`, `not-readily-verifiable`, `non-verifiable`, plus a kind label
  from `ticket`, `feature`, `performance`, `verification-suite` (a `non-verifiable` Task has no
  kind label).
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
  `{"skills": ["<library root>", ...]}`, roots relative or absolute, first match wins. A malformed file, or a root that is not a directory, is
  `WORKFLOW_CONFIG`. With no roots, every skill link is dangling. Written by hand (the user decides; no setup skill).
- **Skill headings** are linked by GitHub-style slug (`#audit-a-suite`).
- **`metadata.applies`** of every skill reached from a link (transitively) are links, reported at
  the skill file's path; a dangling one fails check.
- **`workflow status`** shows each Epic's status, `skill`, last three notes, decisions with
  `User's read: pending`, the ready queue (only when the repository checks clean), and counts of
  dangling links and orphans. Decisions are found by the L2 lead-in in prose; nothing checks them.
- **Not built:** `workflow search` (named in L2 as the read queue's query; `workflow status` covers
  it), and render (later, per the proposal).

## Review fixes (independent review, 2026-11-09)

- **Renames skip code (M3):** prose links are rewritten only outside fenced code and inline code
  spans, by the same rules the link index reads them (`replaceInProse`).
- **Conversion (M4):** every field of the v3 roadmap header has a row: version (latest amendment
  note), shape confirmed (first note), runner and source of truth by area (`instructions`),
  records and locations (Epic description), progress (dropped, derived). The loop template's
  `instructions` gains `Source of truth, by area:`, `Runner:` and `Review count:` items; the
  Epic template gains `Locations:`.
- **Template (M5):** the current Task is the Epic's `in_progress` Task, else `workflow next`. The
  `skill` pin, `workflow@<revision>`, is the suite's source revision: `git rev-parse` in a suite checkout, or the
  revision `setup-workflow` records in `tools.md` for an installed copy; never the project's.
  Rule 22's count is a per-Epic `instructions` value, defaulting to `policy-convergence`'s (a part
  that fails twice, so 2); v3's 3 was the user's. Added: never write a separate handoff or
  progress file; a final independent review of each round's last commit before the completion
  audit.
- **Delegation wording restored:** the coordinator advances on verdicts and may do specialist
  work no worker holds; check for stray processes before each wait.
- **Lows:** timestamps reject impossible dates and times (`2026-02-30`, `T24:00:00Z`, offsets
  over 23:59) for notes, Task and phase comments and `deleted_at`; phase comments are
  append-only (`PHASE_COMMENT_ORDER`) and need a body (`PHASE_COMMENT_EMPTY`); `metadata.applies`
  names must be plain skill names, so lookups stay inside the skills roots; `refs` on an
  undeclared id exits 1 with a message; a config file that cannot be read is `WORKFLOW_CONFIG`,
  and config diagnostics show in `refs` (stderr, JSON) and `status`.
- **Code quality:** `refs` (links mode) and `status` run as `query.links` and `query.status` in
  the application service; one full check builds the link index and keeps it with the checked
  snapshot; one `escapeTerminalControls` (exported from the query service); one source for the
  loop-field list and ranks (`workflow-artifacts.ts`); Spec `derives_from` comes from the Spec
  model's header; relationship values in Epic edits are a `Result`, not a thrown `Error`; dead
  `linksTo` removed; CLI tests cover `refs` and `status` output and exit codes.
- **Placement of Specs (wiki decided item 8)** is written into `to-spec`: next to the module or in
  the spec folder; Spec-wide records in `workflow/specs/`.

## Calls not recorded before

- **Class and kind labels** (`verifiable`, `not-readily-verifiable`, `non-verifiable`; `ticket`,
  `feature`, `performance`, `verification-suite`): bare identifiers, as labels must be, spelled
  from the class and kind names.
- **TextMate grammar:** `run`, `instructions`, `cadence`, `stops` open text blocks and `note`
  scopes like `comment`, so the editor colours the loop like the rest of the Epic.
- **CONTEXT.md additions:** Prose reference, Loop, Note, Link, Code link, Skill link and Decision
  (prose) entries, and the phase card in the Phase entry, so the glossary names every new term.
- **`docs/workflow-cli.md` additions:** sections "An Epic's loop and notes", "Phase cards and
  comments", "Links in prose" (code links, skill links, backlinks, dangling links, orphans) and
  "Status", plus the new `edit` fields in the command table.

## CLI batch 3 (2026-11-09)

Calls made while building the user's chosen list; each open to reversal.

- **List syntax:** `labels`, `blocked_by`, `derives_from`, `parent` and `satisfies` take repeated
  `--set f=a --set f=b`, `f=[a, b]` or `f=a,b` in both `create` and `edit` (one parser,
  `src/workflow-cli/field-values.ts`); forms combine in order; `f=` and `f=[]` are empty. Spec
  `realized_by` and `provides` stay free text.
- **`--text FIELD=TEXT`** mirrors `--file` (same fields) rather than overloading `--set`, so a
  field has one source. **`--now`** is a flag, not a magic `--set note=now` value: it stamps the
  Epic note or the phase or Task comment of that edit with the UTC time to the second, and is
  refused with an explicit timestamp, with no text, or on a Plan or Spec. `create` has no
  `--text` (no comment or note to append there).
- **Refused edits:** a diagnostic is attributed to the flag whose value holds a link the message
  names, else whose field the message names, else the only flag; attributed diagnostics drop the
  line (it exists only in the proposed text). Others keep `file:line` only when that line exists on
  disk. All diagnostic printing in check, create, edit and link de-duplicates, and a refusal
  message that repeats its only diagnostic is not printed.
- **`workflow read PATH:LINE | TIMESTAMP`:** decisions are now reported at the physical line of
  their `Decision (` lead (status shows the same line), and the read flips only the
  `User's read: pending` line of that decision (the paragraph up to a blank line or the next
  decision; Specs: the next five lines). A timestamp names an Epic note; several pending
  decisions in it must be named by line. It does not require a clean check (it changes one word
  of prose).
- **`workflow open @phase.EPIC.Pn`:** refused unless the Epic is `active`, because to-epic's
  approval is `draft` until the user approves, and opening a draft Epic's Tasks would start work
  before that. It needs a clean check, writes one file and reports the opened Task ids; a phase
  with no draft Task is a no-op, not an error.
- **read and open** are CLI writes over `executeRepositoryMutation`
  (`src/workflow-run-writes.ts`), like `create`; they are not JSON-protocol operations yet.
- **`status`:** each Epic block starts with its `in_progress` Tasks (all of them, if several),
  and lists warnings.
- **Epic pin (the runner's ruling):** the canonical NAME is the library, the folder name of a
  `skills` root; a skill name still resolves to its root. A library outside git is
  `EPIC_SKILL_PIN_UNVERIFIED`, a warning: stderr in `check`, `warnings` in `check --json` and in
  `status`; it does not fail check. Warnings travel with the checked snapshot's link index.
- **Help:** `check`, `status`, `edit`, `list`, `show`, `next` and `refs` gained a short
  description for the root listing and a longer one for their own `--help`.

## Fix pass after the independent review (2026-11-09)

- **Edits refuse only what they introduce:** the edit checks the proposed repository and refuses
  only diagnostics not in the checked snapshot (counted per file, code and message, so line shifts
  do not matter). Each refused diagnostic carries the edited `field` whose block holds its line in
  the proposed file (the nearest field header above it); proposal-level refusals carry the field
  they are about. The CLI shows that field's flags (`--set note, --text note`) and drops the
  proposed-only line. Pre-existing diagnostics no longer block; they are one stderr warning
  (`preexistingDiagnostics` in JSON). The message-word guessing is gone.
- **Times:** a note or comment more than 5 minutes ahead of the clock is refused before the
  edit runs (`WorkflowEditOptions.now`); `--now` reads an injectable clock (`runWorkflowCli`'s
  `now`). Task comments get `TASK_COMMENT_ORDER`, as notes and phase comments already had.
- **Emptying needs `--clear FIELD`** (optional fields and lists); empty `--set`, `--text`, empty
  lists and empty notes are usage errors.
- **Task relationships** (`parent`, `blocked_by`, `derives_from`, `satisfies`) are editable with
  the list syntax; the proposal checks the reparsed references equal what was written.
- **Output:** with `--json`, usage errors are one `{"ok": false, "error": {"code": "USAGE"}}`
  object on stdout (`setJsonOutput` per run); refusals of edit, create, link, read and open go to
  stderr in human mode and stdout as JSON with `--json`.
- **read:** a timestamp is tried before `PATH:LINE` with the codec's own validator
  (`isWorkflowTimestamp`) and matched as an instant; the flip is validated by re-reading the
  decisions of the proposed files (only the target's read state may change).
- **Skill anchors:** the token now captures any `#anchor` (uppercase, `_`, one character), so
  every anchor is checked; before, such anchors were silently dropped.
- **Code links** take `:LINE`; past the end is `UNRESOLVED_CODE_LINK`. `refs code:PATH` also
  matches `code:PATH:N`.
- **Orphans:** an Epic with at least one phase is a container, not an orphan.
- **list:** an unknown `--epic` or `--phase` is an error; `--ready` with nothing ready reports the
  same reasons as `next` (one `noReadyReasons`).
- **status --decisions** prints each pending decision's paragraph; `show --notes N|all`.
- **Pins:** git answers are yes, no or failed; a failure (git missing, timeout) is
  `EPIC_SKILL_PIN_GIT_FAILED`, a warning.
- **Code quality:** one `TaskStatusSchema` / `TaskPrioritySchema` (`workflow-schema.ts`); one
  create field parser (`parseSourceFields`); `edit` is parse flags, check flags, read texts, build
  fields from a per-kind field table, decode the request, run.

## Line width 120 (the user, via the runner, 2026-11-09)

- `artifactPrintWidth` and `maximumSpecLineLength` (formatter and Spec model) are 120. The legacy
  `\` wrap-marker threshold (90) is unchanged: it reads files written at 100.
- **Found by the change:** a soft wrap could start a continuation with a Spec field name
  (`returns`, `state`, `source`, ...), which the parser reads as a new field, so the value was cut
  (the `submission-overlap` golden at 120). The formatter now moves such a break one word back.
  It cannot when the only break is before that word (a single over-long token); that case is
  left as it was.
- **Migration risk:** a file formatted at 100 whose line is exactly 100 columns and is followed by
  a continuation one column deeper (a hard token split) reads as a hard break at 120. Such
  splits need a token longer than the line; reformat and diff before trusting the result.
- Boundary tests moved their widths by 20; the `wrap100` CLI fixtures are now `wrap120`.

## Checks

- `nub run test` on the starting commit had 14 failures (the commit `4b64d2b` notes the same on
  main). This work fixed two (the `blocked-by` alias test, and the stale `create plan` help
  expectation from `9d1b44e`) and added none. Twelve remain: the spec-reference migration family
  and the `link --help` test, which need their own investigation.
- `nub run check` (`vp check`) reports formatting issues in 54 files on the starting commit; files
  this work touched were formatted, and lint reports nothing in them.
