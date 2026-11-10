# Workflow CLI command inventory

This inventory describes the CLI whose entry is `src/workflow-cli.ts`; its commands live in
`src/workflow-cli/commands/`, with shared help text and helpers in `src/workflow-cli/`.
The source and application schemas are authoritative if this page drifts.

## Plan verification and module invariants

Plans record verification targets as addressable `V` objects. Each has a title and an indented
scenario description, including prerequisites, expected observations, and links to executable checks.
Maintain these procedures as development proceeds; actual run results belong in Task evidence.

```text
plan Example
title Safe artifact operations
goal
    Preserve user records across repository operations.
verification
    V1 Initialize without overwriting records
        Scenario: src/test/workflow-cli-init.test.ts
        Run: node --test dist/test/workflow-cli-init.test.js
        Expect existing authored records to remain unchanged after repeated initialization.
```

Use `@V1` locally or `@plan.Example.V1` from supported Plan-reference fields elsewhere.
Task `satisfies` relationships still target outcomes (`O` IDs). Author verification entries directly
in the Plan source, like decisions and outcomes; the CLI does not add a separate object-edit route.
Use ordinary path links to scenarios and executables. Plans do not gain outgoing typed Task or Spec
relationships.

Specs support top-level module-wide invariants using the existing declaration syntax:

```text
invariants
    I1 Success is observable only after the complete operation finishes. [@R1]
```

The containing Spec must declare `R1`. Existing owner-scoped invariants remain valid. Both forms
share the local invariant ID namespace and can be cited by coverage `enforced_by` references.

## Start here

```sh
nub run prepack
node dist/workflow-cli/workflow-cli-bootstrap.mjs --help
node dist/workflow-cli/workflow-cli-bootstrap.mjs --version
```

The CLI package is not published yet. These are pre-release commands, run from
the repository checkout after building it. Use Node.js 22.18.0 or newer. The
`fs-ext` dependency builds a native addon during installation. In the examples
below, use `node dist/workflow-cli/workflow-cli-bootstrap.mjs` in place of `workflow` when
running from this checkout.

Commands use the current directory as their repository root unless given
`--root DIR`, which selects that repository instead. `workflow check PATH` is
also supported as an alternative to `workflow check --root PATH`; do not
combine the positional path with `--root`.
The root help groups routes by task and lists command flags separately beneath
each route; `workflow <command> --help` shows full route details. `--json`
selects structured output, and
`--json --help` keeps the structured help response. `--help, -h`,
`--version, -v`, and `--completions <bash|zsh|fish|sh>` are global options;
`sh` is an alias for Bash completion output. Repository routes accept `--root`
at most once. Running the CLI with no arguments displays the top-level help.

For `--file`, `FIELD=PATH|-` means a file path or `-` to read that field from
standard input.

`workflow init [--root DIR]` prepares an existing directory. It creates
`workflow/plans/` and `workflow/tasks/`, rebuilds `workflow/spec.index` from discovered
Specs, and reports created directories and index status. It is safe to repeat,
refuses symlink and non-directory paths, and does not create Plans, Tasks, or
Specs or overwrite authored artifact files.

The canonical index is `workflow/spec.index`. Its entries stay relative to the project root,
for example `specs/Account.spec`, rather than relative to `workflow/`.
Run `workflow init` or `workflow index` to migrate a legacy root `spec.index`.
Migration rebuilds the canonical index and removes the legacy file in one transaction.
It refuses symlink indexes or a symlink `workflow/` directory.

Repository scans exclude installed skills under `.agents/skills`, `.claude/skills`,
`.cursor/skills`, and `.github/skills`, including nested projects. Bundled examples are
not project artifacts and are not added to `workflow/spec.index`.

A nested directory that contains its own `workflow/spec.index` is a separate repository: the
outer repository's scans skip it entirely (artifacts and Specs), while running the CLI inside it
works as usual.

For most commands, `--json` selects JSON result output. `export` without
`--output` is an exception: it prints the raw JSON data envelope to stdout even
without `--json`. A usage error exits 2. Repository validation failures
generally exit 1, and a successful read or write exits 0.

## Shell completions

After installing the package so `workflow` is on `PATH`, generate a static
completion script on stdout from the command tree's declared subcommands, flags,
aliases, arguments, and choices. The script does not inspect workflow repository
data. Effect's [`GlobalFlag`](https://effect.website/docs/v4/api/effect/cli/GlobalFlag)
provides the built-in command-line switch.
Effect documents the built-in [`--completions` global flag](https://effect.website/docs/v4/api/effect/cli/GlobalFlag)
and its [completion script generator](https://effect.website/docs/v4/api/effect/cli/Completions).

### Bash

```sh
mkdir -p ~/.local/share/workflow/completions
workflow --completions bash > ~/.local/share/workflow/completions/workflow.bash
```

Add this line to `~/.bashrc`, then reload it with `source ~/.bashrc`:

```sh
source ~/.local/share/workflow/completions/workflow.bash
```

### Zsh

```sh
mkdir -p ~/.zsh/completions
workflow --completions zsh > ~/.zsh/completions/_workflow
```

Add the following to `~/.zshrc`. Put the `fpath` line before any existing
`compinit` call, then reload the file with `source ~/.zshrc`:

```zsh
fpath=(~/.zsh/completions $fpath)
autoload -Uz compinit && compinit
```

### Fish

```fish
mkdir -p ~/.config/fish/completions
workflow --completions fish > ~/.config/fish/completions/workflow.fish
source ~/.config/fish/completions/workflow.fish
```

Fish auto-loads completion files from this directory; `source` loads it in the
current session.

## An Epic's loop and notes

An Epic can carry the loop that runs it and the notes the run leaves. After the contract fields
come, in this fixed order and each at most once, `skill` (the skills library and the revision
that wrote the loop, `LIBRARY@REVISION`), then the text sections `run`, `instructions`, `cadence` and `stops`, then any
number of `note TIMESTAMP` entries with an indented plain-text body.

```text
epic         V3
title        Flow State v3 production
status       active
description
    Goal, stages, authority and phase cards.
skill        workflow@9b1dd09
run
    1. Read this file, then `workflow show @epic.V3 --tree`.
    2. Take `workflow next --epic V3`; build it with a lead and its sidecars.
instructions
    Leads own 4 sidecars at effort high (the user, 2026-11-08). See @spec.Turn.
cadence
    Review every 60 minutes on the latest checkpoint: cron `7 * * * *`, silent when idle.
stops
    Weekly usage 95%. A large public API change. A guarantee change.
note 2026-11-09T03:15:00Z
    The user: keep going. Phase 2 runs without a stop.
```

`workflow check` reports a field out of order (`EPIC_FIELD_ORDER`), a bad or decreasing note
timestamp (`EPIC_NOTE_TIMESTAMP`, `EPIC_NOTE_ORDER`), an empty note (`EPIC_NOTE_EMPTY`), a
`skill` that is not `LIBRARY@REVISION` (`EPIC_SKILL`) and dangling links in any section or note.
The formatter aligns `skill` like the other fields, wraps the text and keeps the authored order.

The pin's canonical name is the library: the folder name of a root in the `skills` array of
`workflow/config.json` (`workflow` for `.../suites/workflow`). A skill name installed in a root
(`<root>/NAME/SKILL.md`) also resolves, to that root, but write the library. With `skills`
configured, check refuses a name that resolves to nothing (`EPIC_SKILL_PIN_UNRESOLVED`) and a
revision that is not a commit of the library's git repository (`EPIC_SKILL_PIN_REVISION`). A
library outside git cannot be verified (`EPIC_SKILL_PIN_UNVERIFIED`), and a git that cannot run or
times out is `EPIC_SKILL_PIN_GIT_FAILED`; both are warnings, printed on stderr by `check`, listed
by `status` and returned as `warnings` in `check --json`, and neither fails check.

Add a note with `workflow edit @epic.V3 --now --text note="Paused for review."` (`--now` stamps
the current UTC time) or `--set note=2026-11-09T04:00:00Z --file note=note.txt`, or write it with
an editor and run `workflow format --write` and `workflow check`.

### The log file

An Epic's notes may live in their own file beside it, `workflow/tasks/V3/log.task`, so the Epic
file holds only its frame and loop. The log starts with `log V3` (the Epic's id, matching its
folder) and holds only notes, in the same syntax and the same strict time order:

```text
log V3
note 2026-11-09T03:15:00Z
    The user: keep going. Phase 2 runs without a stop.
note 2026-11-09T04:00:00Z
    Decision (agent, 2026-11-09): run P4 before P5. See @task.V3.T16.
```

The log's notes are the Epic's notes everywhere: `show @epic.V3` and `--notes`, `status`, JSON
output, agent decisions and `brief`. `edit @epic.V3 --now --text note=...` appends to the log
when it holds notes or the Epic file holds none (creating the log if needed), and to the Epic
file when that still holds notes and the log holds none (a legacy Epic). To move a legacy Epic's
notes, cut every `note` block from `epic.task` into `log.task` under its `log ID` line.

`workflow check` fails when an Epic has notes in both files (`EPIC_NOTES_IN_BOTH`), when the
header names another Epic (`EPIC_LOG_ID_PATH_MISMATCH`), when the log holds anything but notes
(`EPIC_LOG_FIELD`) and when its folder has no `epic.task` (`EPIC_LOG_WITHOUT_EPIC`). A note
records what was true when it was written, so a dangling link in any Epic note, in the log or a
legacy `epic.task`, record, code or skill, is a warning, not an error; it is still listed by
`refs --dangling`. A note added with `edit` must link what exists when it is written: `edit`
refuses a link it adds to a note that resolves to nothing, while older notes' stale links do not
block it. Links from notes count as incoming links: their targets are not orphans, and a
tombstoned Task a note links is not cleaned up. `log.task` outside `workflow/tasks/<ID>/` is not discovered.

## Phase cards and comments

A phase can say what it is for and record what happened to it as a whole. After `title` come an
optional `description` (the phase card) and dated `comment` entries, then `tasks`:

```text
phase P1
title Core model
description
    Class: build. Gates: suite and lock. Budget: 2 builder rounds.
comment 2026-11-09T03:15:00Z
    Opened after @task.V3.T0 landed.
tasks
    T1
        title    Define the model
        status   open
        priority high
```

`workflow edit @phase.V3.P1 --file description=card.md` replaces or adds the card;
`--now --text comment=TEXT` (or `--set comment=TIMESTAMP --file comment=PATH`) appends a comment
before `tasks`. Fields out of order
are `PHASE_FIELD_ORDER`; a bad timestamp is `PHASE_COMMENT_TIMESTAMP`.

## Links in prose

`workflow check` also resolves the `@…` references written in prose: titles, Plan goals and
object descriptions, Epic descriptions and loop sections, Epic notes, phase descriptions and
comments, Task descriptions, acceptance, comments and deletion reasons, and Spec text. A token that
starts with `@plan.`, `@spec.`, `@task.` or `@epic.` must parse and resolve: `@plan.Road`,
`@plan.Road.O1`, `@plan.Road.{O1,D2}`, `@spec.Turn`, `@spec.Turn.R1`, `@task.V3.T7`, `@epic.V3`.
A dangling one is `UNRESOLVED_PROSE_REFERENCE`; one that is not a valid reference, such as
`@task.V3.P1.T7`, is `MALFORMED_PROSE_REFERENCE`. A bare local ID such as `@T7` or `@O2` is checked
when it can bind to the artifact it is written in. Other `@words`, fenced code and inline code
spans are ignored. Renaming a Plan, Plan object, Epic or Task rewrites its prose links too.

### Code links

`code:PATH` links to a file in the repository, `code:PATH:LINE` to a line of it and
`code:PATH#TEXT` to text in it, such as a function or a named test id:
`code:src/core/turn.ts#admit`. `workflow check` fails when the file is missing or outside the
repository, LINE is past its end, or it does not contain TEXT (`UNRESOLVED_CODE_LINK`).

### Skill links

`skill:NAME` links to an installed skill and `skill:NAME#heading` to a heading in it, written as its
slug (`skill:policy-testing#audit-a-suite` for "Audit a suite"). Skills are found through the
ordered `skills` array in `workflow/config.json`, a list of skill-library roots; the first root that has
`NAME/SKILL.md` wins:

```json
{ "skills": [".agents/skills", "/path/to/another/skill-library"] }
```

Roots are relative to the repository root or absolute. The `metadata.applies` list of every skill
reached is a list of links too, so a deleted skill shows up as dangling. A missing skill or heading
is `UNRESOLVED_SKILL_LINK`; every anchor written after `#` is checked against the slugs, so
`#Audit` or `#x` dangles. With no roots configured, every skill link is. A malformed config, or a
root that is not a directory, is `WORKFLOW_CONFIG`.

### Backlinks, dangling links and orphans

Links are stored once, where they are written; backlinks are derived.

- `workflow refs @plan.Road.O1` (any id: `@plan.ID[.O1]`, `@epic.ID`, `@task.EPIC.T1`,
  `@spec.ID.R1`), `workflow refs code:src/turn.ts[#admit]` or `workflow refs skill:NAME` lists every
  link to it, relationship fields and prose, with file and line. A whole `@spec.ID` keeps its typed
  incoming and outgoing relationships; add `--links` for every link to it.
- `workflow refs --dangling` lists links to nothing and exits 1 when there are any.
- `workflow refs --orphans` lists objects nothing links to: a report, never a failure. An Epic
  with phases contains its Tasks and is not an orphan.

Both report even when `workflow check` fails. Editor diagnostics come from the incremental
workspace validator and do not include prose, code or skill links; `edit` checks every link it
adds, code and skill links included.

## Status

`workflow status [--json] [--root DIR]` shows a derived home view, never stored: each Epic with its
status, its in-progress Tasks first (`in progress: @task.V3.T4 ...`), its loop (`skill`) and its
last three notes; warnings (such as an unverified Epic pin); the count of decisions agents made;
the ready queue (when the repository checks clean); and counts of dangling links and orphans. A
decision is prose written by the convention below; it is found, never checked. The lead-in may be
bold, and `Why:` and `Reverse:` may be paragraphs of their own:

```text
Decision (agent, 2026-11-09): reset per record, reported per definition.
Why: resetting records that still decode loses data for no safety gain.
Reverse: reset every record of the definition; one rule in the boot.
```

Nothing tracks whether the user has read a decision: the user may overturn one at any time.

## Briefing a lead

`workflow brief @task.EPIC.T1 [--check] [--json] [--root DIR]` prints, read-only, what a lead
needs for one Task, in this order:

1. **Task**: what `show @task` prints, with the Task's `file:line`.
2. **Phase**: the phase card (description and comments) with its `file:line`, without the Tasks.
3. **Specs**: every Spec or Plan item the Task links, in its relationship fields
   (`derives_from`, `satisfies`) or its prose, and every Spec whose relationship field links the
   Task (`spec-trace`), each in full with its id and `file:line`. A whole linked Spec or Plan is
   its file; an object is its block. An object inside a listed whole record is not repeated.
4. **Constraints**: the bullets of the Epic description's `## Constraints` section whose scope
   covers the Task's phase. Each parenthesis holding a `;` gives a scope, the text after its last
   `;`, as in `(the user, 2026-11-09; P3 to P10)`: `whole run`, a phase (`P4`), a range
   (`P3 to P10`), or a list of them (`P3, P4`). A bullet with several such parentheses covers the
   phase when any of them does; phases compare in id order (`P2` before `P10`). A bullet with no
   scope, or with one that cannot be read (a reversed range among them), is always included and
   marked `(scope not read; included)`.
5. **Notes**: the Epic's notes (from `log.task` or a legacy `epic.task`) that link the Task, an
   item of section 3, the whole Spec or Plan of a listed object, or an object inside a listed
   whole record, each with its time and `file:line`.

Record links from the Task that resolve to nothing are listed under **Missing**; `--check` exits
1 when there are any. The brief is built even when `workflow check` fails (`valid: false` in
`--json`); a reference that names no Task exits 1.

## Readability lint and Markdown tables

`workflow lint [path] [--json] [--root DIR] [--strict]` reports advisory
findings for Plan decisions without descriptions, session residue, Plan object
IDs out of numeric order, and Markdown table cells longer than 60 characters
under `workflow/`. Table rows are exempt from the 120-character line limit, so a
wide table of short cells is not a finding. The optional positional path selects the repository root
and cannot be combined with `--root`. Lint is read-only and does not change
`workflow check` results. Findings exit 0 by default; `--strict` exits 1 when
findings are present. Usage errors exit 2.

`workflow format --check` and `workflow format --write` also align GFM table
cells and separator rows in ordinary Markdown files under `workflow/`. They
preserve fenced code blocks and do not apply table formatting to fenced-Spec
Markdown. Table formatting uses the existing format validation and transaction
behavior.

`workflow status --decisions` prints each agent decision in full, under the `file:line` of its
lead.

## Editing: lists, inline text and times

Every list field (`labels`, `parent`, `blocked_by`, `derives_from`, `satisfies`; an Epic's
`blocked_by` and `derives_from`; a Spec's `derives_from`) takes one syntax in both `create` and
`edit`: repeated `--set labels=a --set labels=b`, an artifact-style array `--set labels=[a, b]`,
or `--set labels=a,b`; the forms combine in order. Items have no spaces; anything else is one
usage error naming the flag. A Task's relationships can be set this way as well as with `link`.

A text field comes from `--set FIELD=VALUE` (one line), `--text FIELD=TEXT` (inline, any length,
any field `--file` accepts) or `--file FIELD=PATH|-`; one source per field. An empty value (or an
empty list) is refused: `--clear FIELD` removes an optional field (assignee, defer_until,
description, acceptance, deleted_at, deletion_reason, cleanup_when_unreferenced) or empties a
list. An Epic note and a phase or Task comment append: the time from `--now` (the current UTC
time, to the second) or `--set note|comment=TIMESTAMP`, at most 5 minutes in the future, and the
text from `--text` or `--file`; an empty note or comment is refused. Task comments, like notes
and phase comments, never go back in time (`TASK_COMMENT_ORDER`).

An edit is checked as `workflow check` would check the result, and only diagnostics the edit
introduces refuse it. Each names the flags of the field it comes from (the field whose block holds
it in the proposed file), for example
`workflow/tasks/V3/epic.task (--set note, --text note): UNRESOLVED_PROSE_REFERENCE: ...`, instead
of a line that exists only in the proposed text; a diagnostic from no edited field keeps its
`file:line`. Diagnostics the repository already had do not block the edit: they print as one
warning on stderr (`preexistingDiagnostics` in `--json`). Every diagnostic prints once.

Refusals and errors go to stderr; with `--json`, the result (including a usage error, as
`{"ok": false, "error": {"code": "USAGE", ...}}`) goes to stdout. This holds for `edit`,
`create`, `link`, `read` and `open`.

## Opening a phase

`workflow open @phase.EPIC.P1` turns every `draft` Task of the phase `open` in one checked write
and reports how many (`Opened 8 draft Tasks in @phase.V3.P4: T16, ...`). Other statuses are left
alone; a phase with no draft Task writes nothing. It is refused unless the repository checks clean
and the Epic is `active`, because a draft Epic's work waits for the user's approval.

## What show, next, list and refs print

- `show @task...`: `@task.EPIC.T1 [status priority] title (phase)`, the file, each set field
  (assignee, work type, defer until, labels, deletion reason), then description, acceptance and
  comments. `show @epic...`: description, the loop (skill, run, instructions, cadence, stops) and
  its last three notes (`--notes N` or `--notes all` for more). `show @plan...`: goal and each section's objects. `show @phase...`: the card,
  comments and Tasks.
- `next`: an in-progress Task first (`In progress: ...`), then the next ready one. With nothing
  ready it says why: the task count by status, how many are blocked by an unresolved blocker, and
  the Epics not active (a draft Epic's Tasks are never ready).
- `list task`: one line per Task with its phase, then `Total: N tasks.`; `--blocked` adds each
  Task's unresolved blockers; `--ready` with nothing ready says why, as `next` does. An unknown
  `--epic`, `--phase` or `--status` value is an error, not an empty list.
- `refs`: each link once, at the physical line it is written on, sorted by file then line.
  `refs @phase.EPIC.P1` collects links to the phase's Tasks; `refs @epic.ID` links to the Epic and
  all its Tasks.

## Commands

| Command                                                                                                                                                                                             | Can do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Cannot do / limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflow init [--root DIR] [--json]`                                                                                                                                                               | Create missing `workflow/`, `workflow/plans/`, and `workflow/tasks/` directories and rebuild `workflow/spec.index` from existing Specs. Reports which directories were created and whether the index was written.                                                                                                                                                                                                                                                                                                                                                                                                                          | Root must already exist as a real directory. Refuses symlinks and non-directory paths. Does not create Plans, Tasks, or Specs and does not overwrite authored artifacts.                                                                                                                                                                                                                                                                                                                                          |
| `workflow check [path] [--json] [--root DIR]`                                                                                                                                                       | Validate one repository, including artifact structure, references, graph rules, and `workflow/spec.index`; report diagnostics. The optional positional path is an alternative to `--root`.                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Read-only: it does not create an index, format files, or repair diagnostics. Positional path and `--root` cannot be combined. The root must already exist as a real directory.                                                                                                                                                                                                                                                                                                                                    |
| `workflow lint [path] [--json] [--root DIR] [--strict]`                                                                                                                                             | Report advisory Plan and Markdown findings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Read-only; `--strict` exits 1 when findings are present. Positional path and `--root` cannot be combined.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `workflow list task [filters]`                                                                                                                                                                      | List task summaries with their phase and a total; `--blocked` adds unresolved blockers; filter by `--text`, `--status`, `--epic`, `--phase`, `--assignee`, `--priority` (`low`, `medium`, `high`, `max`), `--label`, `--ready`, or `--blocked`.                                                                                                                                                                                                                                                                                                                                                                                            | No pagination or explicit sort controls. `--ready` and `--blocked` cannot be combined. Unknown `--epic` or `--status` values are errors. Every query first validates the full repository and returns no partial rows for an invalid repository.                                                                                                                                                                                                                                                                   |
| `workflow list epic [--text TEXT] [--status VALUE] [--epic ID]`                                                                                                                                     | List Epic summaries, optionally matching text, status, or Epic ID.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Task-only filters (`--phase`, `--assignee`, `--priority`, `--label`, `--ready`, `--blocked`) do not apply. No pagination or explicit sort controls.                                                                                                                                                                                                                                                                                                                                                               |
| `workflow list spec`                                                                                                                                                                                | List Spec summaries.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Spec listing accepts no filters. Every query validates the full repository and returns no partial rows for an invalid repository.                                                                                                                                                                                                                                                                                                                                                                                 |
| `workflow show REF [--tree\|--why]`                                                                                                                                                                 | Show one canonical `@task.Epic.T1`, `@phase.Epic.P1`, `@epic.Epic`, or `@spec.ID` reference. Also `@plan.ID`. Prints the fields readably (Task: file, set fields, description, acceptance, comments; Epic: description, loop, last notes). `--tree` shows task, phase, or Epic hierarchy; task `--why` explains readiness and blockers.                                                                                                                                                                                                                                                                                                    | One reference per call. `--tree` and `--why` are mutually exclusive; `--why` applies only to task references.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `workflow brief @task.EPIC.T1 [--check]`                                                                                                                                                            | Print what a lead needs for one Task: the Task as `show` prints it, its phase card, every Spec or Plan item it links (and Specs that link it) in full with `file:line`, the Epic's `## Constraints` bullets whose scope covers its phase, and the Epic notes that link it or those items.                                                                                                                                                                                                                                                                                                                                                  | Read-only. One Task per call. A constraint scope it cannot read is included, never dropped. `--check` exits 1 when a linked record is missing.                                                                                                                                                                                                                                                                                                                                                                    |
| `workflow refs ID [--links]`, `workflow refs --dangling`, `workflow refs --orphans`                                                                                                                 | Show every link to an id, `@phase`, `@epic`, `code:` or `skill:` target, each once at its physical line, sorted; a phase or Epic collects links to its Tasks. A whole `@spec.ID` shows its typed references unless `--links`.                                                                                                                                                                                                                                                                                                                                                                                                              | `--dangling` exits 1 when links resolve to nothing; `--orphans` is a report. Every query validates the full repository and returns no partial rows for an invalid repository.                                                                                                                                                                                                                                                                                                                                     |
| `workflow next [--epic ID]`                                                                                                                                                                         | Return the highest-priority currently ready task, optionally within one Epic, after any in-progress Task; with none ready, say why (counts by status, blocked, Epics not active). Tie-breaking is deterministic.                                                                                                                                                                                                                                                                                                                                                                                                                           | Read-only suggestion, not a claim/lock/queue operation. It returns at most one task and does not record history. An unknown `--epic` is an error.                                                                                                                                                                                                                                                                                                                                                                 |
| `workflow create plan --id ID --set title=... --file goal=PATH\|-`                                                                                                                                  | Create a Plan at `workflow/plans/ID.plan`; optional `--set status=...` and `--path workflow/plans/project-1/ID.plan`. Nested parent directories are created transactionally. The repository-relative path must remain under `workflow/plans`, use safe segments, and end in the matching `ID.plan`; symlink ancestors and existing targets are refused. Logical identity remains `@plan.ID`. The whole proposed repository is checked before transactional write.                                                                                                                                                                          | The argv form exposes only title/status and goal text. It cannot create arbitrary Plan objects or modify an existing Plan. The typed JSON protocol accepts full Plan source and an optional `input.path` with the same path rules.                                                                                                                                                                                                                                                                                |
| `workflow create epic --id ID --set title=... --set status=... [fields]`                                                                                                                            | Create an Epic file; supports description, `blocked_by`, and `derives_from` through `--set` or description through `--file description=...`. Validates the proposed graph before writing.                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Does not edit an existing Epic. `--set description` and `--file description` are exclusive. List fields take repeated `--set`, `[a, b]` or `a,b`; other repeated `--set` keys are rejected.                                                                                                                                                                                                                                                                                                                       |
| `workflow create phase --epic ID [--id Pn] --set title=...`                                                                                                                                         | Add a titled phase to an existing Epic; can choose the next unused phase ID automatically.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Only creates a phase with a title; it cannot create tasks in the same operation or edit an existing phase.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `workflow create task --epic ID --phase Pn [--id Tn] --set title=... --set status=... --set priority=... [fields]`                                                                                  | Add a task to an existing phase. Optional `--set` fields: `labels`, `work_type`, `assignee`, `defer_until`, `parent`, `blocked_by`, `derives_from`, `satisfies`. Description and acceptance text can come from `--file`. IDs can be generated.                                                                                                                                                                                                                                                                                                                                                                                             | Cannot create a task comment or tombstone fields in the create operation. The phase and Epic must already exist.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `workflow create spec --id ID --path RELATIVE.spec --set status=... --set basis=... --set location=... [--set derives_from=...] [--set realized_by=...] [--set provides=...] [--file body=PATH\|-]` | Create a Spec; `status`, `basis`, and `location` are required. `derives_from`, `realized_by`, `provides`, and body are optional. Updates `workflow/spec.index` in the same validated mutation.                                                                                                                                                                                                                                                                                                                                                                                                                                             | Cannot use absolute paths, traversal, backslashes, protected directories, or an existing target path. It creates only a `.spec` file; fenced Markdown Specs are not create targets.                                                                                                                                                                                                                                                                                                                               |
| `workflow edit REF [--set FIELD=VALUE] [--text FIELD=TEXT] [--file FIELD=PATH\|-] [--now]`                                                                                                          | Edit Plan fields `title`, `status`, `goal`; Epic `title`, `status`, `description`, `blocked_by`, `derives_from`, `skill`, `run`, `instructions`, `cadence`, `stops`, `note`; phase `title`, `description`, `comment`; task `title`, `status`, `priority`, `assignee`, `labels`, `defer_until`, `description`, `acceptance`, `comment`, `deleted_at`, `deletion_reason`, `cleanup_when_unreferenced`; Spec `status`, `basis`, `location`, `realized_by`, `derives_from`, `provides`. Multiline text can use `--text` or `--file`; list fields take repeated `--set`, `[a, b]` or `a,b`; nullable fields can be cleared with an empty value. | Does not edit Spec declaration/body text. It cannot change task relationship fields through the edit route; use `link`. `work_type` is create-only. Repeated values are limited to list fields. A comment needs a time (`--now` or `--set comment=TIMESTAMP`) and a body (`--text` or `--file`); so does an Epic note, which is always appended after the existing notes. A refused edit names the flag at fault. A missing Epic field is inserted in its fixed place.                                            |
| `workflow link SOURCE TARGET --type TYPE` / `workflow unlink SOURCE TARGET --type TYPE`                                                                                                             | Add or remove one `parent`, `blocked-by`, `derives-from`, `satisfies`, or `spec-trace` relationship. Validates endpoints, relation direction, cardinality, and the resulting repository; link removal also runs eligible tombstone cleanup.                                                                                                                                                                                                                                                                                                                                                                                                | One source-target pair per call; the CLI does not accept grouped-reference sugar such as `@plan.Name.{D1,C1}`. Relation kinds have specific endpoint rules: `satisfies` targets an existing Plan outcome; `spec-trace` links a Spec to a task or Plan.                                                                                                                                                                                                                                                            |
| `workflow open @phase.EPIC.P1`                                                                                                                                                                      | Turn every `draft` Task of the phase `open` in one checked write; report how many.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Refused unless the repository checks clean and the Epic is `active`. Other statuses are left alone.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `workflow format [path] --check [--indent-width 2\|4]`                                                                                                                                              | Check canonical formatting for `.spec`, fenced-Spec Markdown, `.plan`, and `.task` artifacts, plus GFM tables in ordinary Markdown under `workflow/`; exit 1 when changes are needed. Optional path scopes the result to a discovered artifact. Indentation defaults to four spaces; `--indent-width` accepts `2` or `4`.                                                                                                                                                                                                                                                                                                                  | Every field can span multiple lines. Values wrap at 120 columns with indentation-aligned continuation lines and no visible trailing backslash marker. Blank lines preserve paragraph breaks, and authored hard line breaks remain. Only ordinary Markdown tables under `workflow/` are aligned. Fenced code stays unchanged, and fenced-Spec Markdown keeps its existing formatter path. It analyzes repository candidates before path selection, so unrelated invalid candidates may block a targeted operation. |
| `workflow format [path] --write [--indent-width 2\|4]`                                                                                                                                              | Format supported artifacts, validate the proposed repository, and transactionally write changed files with the selected indentation width.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Requires exactly one of `--check` or `--write`. It does not bypass validation or follow symlink targets.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `workflow index [--dry-run]`                                                                                                                                                                        | Rebuild sorted `workflow/spec.index` entries from discovered `.spec` files; dry-run previews.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Does not repair malformed Specs or duplicate Spec IDs. Refuses a non-regular/symlink index and leaves the repository unchanged on validation failure.                                                                                                                                                                                                                                                                                                                                                             |
| `workflow cleanup [--dry-run]`                                                                                                                                                                      | Remove tombstone tasks marked `cleanup_when_unreferenced` after confirming no incoming references remain; dry-run previews.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Does not delete unmarked or still-referenced tombstones. Invalid graph/reference state prevents writes.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `workflow migrate spec-refs [--dry-run]`                                                                                                                                                            | Migrate unambiguous legacy Spec references in `.spec` and fenced-Spec Markdown; default mode writes the validated proposal transactionally.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Does not migrate `.plan` or `.task`. Ambiguous/unmapped references (including legacy `implements`/`depends`) or invalid repository state refuse the write.                                                                                                                                                                                                                                                                                                                                                        |
| `workflow export [--output FILE]`                                                                                                                                                                   | Export validated `.spec`, `workflow/plans/*.plan`, and `workflow/tasks/*.task` content as a version-1 JSON envelope. Without `--output`, print the raw envelope to stdout regardless of `--json`. With `--output`, write the envelope to the file and print a status result (human or `--json`).                                                                                                                                                                                                                                                                                                                                           | Does not export `workflow/spec.index`, Markdown-wrapped Specs, or unrelated repository files. Invalid workflow artifacts block export; a missing/stale index alone does not.                                                                                                                                                                                                                                                                                                                                      |
| `workflow import < FILE [--dry-run]`                                                                                                                                                                | Read a version-1 JSON envelope from standard input, preview or create supported artifact files, validate the proposed repository, and regenerate `workflow/spec.index`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | No input file flag, overwrite, or delete mode. Paths must be safe supported artifact paths. Existing differing content and conflicting duplicate paths are refused without partial writes.                                                                                                                                                                                                                                                                                                                        |

`list`, `create`, and `migrate` without a leaf action show usage; they do not
perform a default operation. The `format` command requires an explicit mode.

## Common workflows

Run commands from the repository root or pass `--root DIR`:

```sh
workflow init
workflow check
workflow list spec --root ./another-repository
workflow show @spec.CliGuide
workflow refs @spec.CliGuide
workflow format --check
workflow format --write
```

Create a Spec with its body supplied on standard input, then inspect it:

```sh
workflow init
mkdir -p specs
workflow create spec --id CliGuide --path specs/CliGuide.spec \
  --set status=proposed --set basis=contract --set location=docs/cli.md \
  --file body=- <<'SPEC'
requirements
    R1
        source CLI package contract.
        must Expose one installed workflow command.
coverage
    @R1
        enforced_by package metadata
        proven_by [@T1]
tests
    T1 Installs the package in a clean consumer.
SPEC
workflow edit @spec.CliGuide --set status=accepted
```

The Spec create operation updates `workflow/spec.index` with the artifact. The edit
operation changes metadata; editing declarations and body text is done in the
Spec file itself.

Formatter continuations carry parser cues without a visible marker. Trailing separator
whitespace before a same-indent continuation marks a soft word wrap and is preserved as
parser data. An exactly 120-column line followed by a continuation indented one column
deeper marks a hard token split; that one-column-deeper layout is reserved for token
splits. Use a same-indent uncued continuation for an authored hard line break. The
formatter never wraps prose so that a continuation starts with a Spec field name
(`state`, `returns`, `source`, ...), which would end the value there; it breaks one word
earlier instead. Blank
lines preserve paragraphs. Trailing spaces are intentional parser data and must survive
whitespace cleanup.

## Output JSON and typed stdin protocol

These are two separate interfaces:

1. `workflow COMMAND ... --json` (and other leaf commands with `--json`) runs the
   selected argv command and emits that command's JSON result.
2. `workflow --json < request.json` reads one version-1 typed request from
   stdin and emits one versioned response. For example:

   ```sh
   workflow --json < request.json
   ```

The protocol operations are `check`; `query.list`, `query.show`,
`query.references`, `query.next`, `query.batch`, `query.links`, `query.status`,
`query.brief`;
`repair.format`, `repair.index`, `repair.cleanup`, `repair.migrate.spec-refs`;
`data.export`, `data.import`; `write.create.plan`, `.epic`, `.phase`, `.task`,
`.spec`; `write.edit.plan`, `.epic`, `.phase`, `.task`, `.spec`; and
`write.link`. Requests carry
`version: 1`, an operation name, a root path, operation-specific input, and an
optional `requestId`. Schema failures are rejected before repository work.

`query.batch` is protocol-only; there is no argv subcommand. It accepts a list
of `query.list`, `query.show`, or `query.next` requests for the same root and
runs them against one fresh, validated repository snapshot. Results remain in
input order and retain each query's response shape and request ID. It is
read-only and cannot batch writes, repairs, or data operations. An empty batch
returns `results: []` without reading the repository.

The protocol is one JSON request per process invocation, not a JSON-lines
session. CLI controls such as `--help` and `--version` are argv-only; they are
not protocol operations.
`export --output` is also argv-only; the protocol export writes the
envelope in its response. Human-readable output is not part of the typed
protocol. Argv and protocol use the same application service, but their JSON
response wrappers are not identical for every leaf command.

## Implementation boundary

`workflow` is the package's only public executable. The older single-file Spec
dispatcher in `src/cli.ts` remains an internal compatibility and test surface;
it is not installed as a second command or documented as an end-user workflow.

## Source and behavioral evidence

- Command tree and shared flags: `src/workflow-cli.ts`,
  `src/workflow-cli/context.ts`.
- Route capabilities: `src/workflow-cli/commands/`.
- Typed request/result schemas and dispatch: `src/workflow-application.ts`.
- CLI behavior and protocol tests: `src/test/workflow-cli.test.ts`,
  `src/test/workflow-*-cli.test.ts`, `src/test/workflow-*-protocol.test.ts`.
- Legacy single-file tests: `src/test/cli.test.ts`.
