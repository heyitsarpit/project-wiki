# wk CLI command inventory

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

A `coverage` entry is one line: the requirement, then its fields in the order `enforced_by`,
`proven_by`, `open_by`, which `wk format` aligns in columns:

```text
coverage
    @R1   enforced_by [@I1]                          open_by [@Q1]
    @R2   enforced_by [@I2, @I3]                     open_by [@Q1]
    @R8   enforced_by [@I8], placement input rule    open_by [@Q1]
```

An entry over 120 characters wraps onto an indented continuation line that starts with a field,
and only that entry leaves the columns. The old block form (the requirement alone on a line with
each field indented under it) is rejected with `COVERAGE_BLOCK_FORM`; rewrite it as one line.

## Start here

```sh
nub run prepack
node dist/workflow-cli/workflow-cli-bootstrap.mjs --help
node dist/workflow-cli/workflow-cli-bootstrap.mjs --version
```

The CLI package is not published yet. These are pre-release commands, run from
the repository checkout after building it. Use Node.js 22.18.0 or newer. The
`fs-ext` dependency builds a native addon during installation. In the examples
below, use `node dist/workflow-cli/workflow-cli-bootstrap.mjs` in place of `wk` when
running from this checkout.

Commands use the current directory as their repository root unless given
`--root DIR`, which selects that repository instead. `wk check PATH` is
also supported as an alternative to `wk check --root PATH`; do not
combine the positional path with `--root`.
The root help groups routes by task and lists command flags separately beneath
each route; `wk <command> --help` shows full route details. `--json`
selects structured output, and
`--json --help` keeps the structured help response. `--help, -h`,
`--version, -v`, and `--completions <bash|zsh|fish|sh>` are global options;
`sh` is an alias for Bash completion output. Repository routes accept `--root`
at most once. Running the CLI with no arguments displays the top-level help.

For `--file`, `FIELD=PATH|-` means a file path or `-` to read that field from
standard input.

`wk init [--root DIR]` prepares an existing directory. It creates
`wiki/plans/` and `wiki/tasks/` (under the records folder, `wiki` by default; `--dir NAME` picks another) and reports created directories. It is safe to repeat,
refuses symlink and non-directory paths, and does not create Plans, Tasks, or
Specs or overwrite authored artifact files.

Specs live under the records folder, in `wiki/specs/` by default (`wiki/specs/**.spec`, and fenced
Markdown Specs in `wiki/specs/**.md`). Nothing outside the records folder is read, and there is no
index file.

Because only the records folder is read, large unrelated trees (vendored code, installed skills,
nested projects) cost nothing and cannot contribute Specs. A nested project is simply a directory
that is never visited.

For most commands, `--json` selects JSON result output. `export` without
`--output` is an exception: it prints the raw JSON data envelope to stdout even
without `--json`. A usage error exits 2. Repository validation failures
generally exit 1, and a successful read or write exits 0.

**Output budget.** Text listings (`refs` links, `--dangling` and `--orphans`,
`list`, `agenda`, `status --decisions` and `show --items`) print at most 50 rows, then one line
`… and N more (--limit N or --all)`. `--limit N` sets the count and `--all` prints every row; the two
cannot be combined, and `N` is 1 or more. Exit codes and counts (`Total:`, `N results`) come from the whole
result. `--json` is complete unless `--limit N` is given: then the list is cut to N rows and `total` sits
beside it (`incomingTotal` and `outgoingTotal` for a Spec's `refs`; `record.total` for `show --items`).
Three commands count rows differently. `agenda` counts records, in text and in JSON. `check` and `lint` group their
findings by code (`lint` puts the biggest code first and prints the explanation a code's findings share once, with
only `path:line` and the varying detail, such as `61 chars`, on each row): text prints a `CODE (count)` line, then up to 5 rows of that code (`--limit N` sets the 5),
`… and N more (--limit N or --all)` for what the code left out, and a last line naming the flags when any code
was cut; `check --json --limit N` and `lint --json --limit N` keep N rows per code, listed code by code, with `total` beside
them. Items inside a shown agenda record are never cut, only records.

## Shell completions

After installing the package so `wk` is on `PATH`, generate a static
completion script on stdout from the command tree's declared subcommands, flags,
aliases, arguments, and choices. The script does not inspect workflow repository
data. Effect's [`GlobalFlag`](https://effect.website/docs/v4/api/effect/cli/GlobalFlag)
provides the built-in command-line switch.
Effect documents the built-in [`--completions` global flag](https://effect.website/docs/v4/api/effect/cli/GlobalFlag)
and its [completion script generator](https://effect.website/docs/v4/api/effect/cli/Completions).

### Bash

```sh
mkdir -p ~/.local/share/wk/completions
wk --completions bash > ~/.local/share/wk/completions/wk.bash
```

Add this line to `~/.bashrc`, then reload it with `source ~/.bashrc`:

```sh
source ~/.local/share/wk/completions/wk.bash
```

### Zsh

```sh
mkdir -p ~/.zsh/completions
wk --completions zsh > ~/.zsh/completions/_wk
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
wk --completions fish > ~/.config/fish/completions/wk.fish
source ~/.config/fish/completions/wk.fish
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
    1. Read this file, then `wk show @epic.V3 --tree`.
    2. Take `wk next --epic V3`; build it with a lead and its sidecars.
instructions
    Leads own 4 sidecars at effort high (the user, 2026-11-08). See @spec.Turn.
cadence
    Review every 60 minutes on the latest checkpoint: cron `7 * * * *`, silent when idle.
stops
    Weekly usage 95%. A large public API change. A guarantee change.
note 2026-11-09T03:15:00Z
    The user: keep going. Phase 2 runs without a stop.
```

`wk check` reports a field out of order (`EPIC_FIELD_ORDER`), a bad or decreasing note
timestamp (`EPIC_NOTE_TIMESTAMP`, `EPIC_NOTE_ORDER`), an empty note (`EPIC_NOTE_EMPTY`), a
`skill` that is not `LIBRARY@REVISION` (`EPIC_SKILL`) and dangling links in any section or note.
The formatter aligns `skill` like the other fields, wraps the text and keeps the authored order.

The pin's canonical name is the library: the folder name of a root in the `skills` array of
`wiki/config.json` (`workflow` for `.../suites/workflow`). A skill name installed in a root
(`<root>/NAME/SKILL.md`) also resolves, to that root, but write the library. With `skills`
configured, check refuses a name that resolves to nothing (`EPIC_SKILL_PIN_UNRESOLVED`) and a
revision that is not a commit of the library's git repository (`EPIC_SKILL_PIN_REVISION`). A
library outside git cannot be verified (`EPIC_SKILL_PIN_UNVERIFIED`), and a git that cannot run or
times out is `EPIC_SKILL_PIN_GIT_FAILED`; both are warnings, printed on stderr by `check`, listed
by `status` and returned as `warnings` in `check --json`, and neither fails check.

Add a note with `wk edit @epic.V3 --now --text note="Paused for review."` (`--now` stamps
the current UTC time) or `--set note=2026-11-09T04:00:00Z --file note=note.txt`, or write it with
an editor and run `wk format --write` and `wk check`.

### The `.log` file

An Epic's log is `wiki/tasks/ID/ID.log`; any other log is `wiki/specs/NAME.log`. It is small on purpose:

```text
log V3

note 2026-11-15T10:21:13Z
    Run started at `344aa819`; current Task @task.V3.T63; no live agents.

note 2026-11-15T12:55:45Z
    Decision (user, 2026-11-15): "i'm setting the limit to 100%". The usage reserve is 100 percent weekly.
```

`wk check` enforces: the first line is `log NAME`, NAME being the file's (`LOG_NAME_MISMATCH`,
`LOG_HEADER`, and `LOG_PATH` under `tasks/`); each entry is `note` and a UTC timestamp that never
goes back (`LOG_TIMESTAMP`, `LOG_NOTE_ORDER`); its body is 1 to 3 lines of at most 120 characters,
indented 4 spaces (`LOG_BODY_LINES`, `LOG_LINE_LENGTH`); nothing else is allowed (`LOG_FIELD`);
and every `@` and `code:` link in a body resolves, as an error (unlike `log.task` notes). A log is
append-only: a correction is a new note. A decision is a note whose body leads with
`Decision (user|agent, date):`. `wk format` writes the canonical form (one blank line before each
note) and is stable.

`wk log add LOG --text "..."` appends a note stamped with the current UTC time, already formatted;
it is refused when the text needs more than 3 lines of 116 characters. `wk log show LOG [--last N]
[--link @ID]` prints the notes, oldest first; with `--json` it prints JSONL, one object per note:
`{"log","timestamp","body","links"}`. `--link @spec.Turn` keeps notes linking that record or one of
its items.

`wk log add LOG --decision @kind.name#slug` writes a pointer note instead of restating a decision:
`Decided (<judge>, <date>): @kind.name#slug, <item title>` (`Accepted (...)` for an `accepted` tag),
the judge and date read from the item's own tag, so the decision lives once. It is refused when the
item does not exist or has no `decided` or `accepted` tag, and `--text` cannot be combined with it.
`wk check` reports `DUPLICATE_DECISION` for a `.log` note or `.task` comment that carries a `decided`
or `accepted` tag and links a Markdown item that carries one; `wk edit` and `wk log add` refuse to
add one (the repository it was measured on had none, so it is a check diagnostic, not only a lint
finding).

For an Epic, `status`, `brief`, `show @epic.ID --notes` and `edit @epic.ID --now --text note=...` use
`ID.log` once it exists. While `log.task` is being migrated, both files are read, and new notes
are written only to the `.log`; `wk check` fails when both hold notes (`EPIC_NOTES_IN_BOTH`).
An Epic with neither file gets a `ID.log` from `edit`.

`wk log migrate FILE [--name LOG] [--dry-run]` converts a `log.task` (to `ID.log`) or a Markdown log
whose `## ` headings carry a date (to `NAME.log`, each such section a note stamped at that date's
midnight UTC and led by the Spec its heading names, as `@spec.WriteLanes.R4:`) and writes it beside
the source, which it keeps. A note that needs more than 3 lines, and a section with no date, are
reported and left out, never cut; the exit status is 1 when any is.

### The log file (`log.task`, being replaced by `.log`)

An Epic's notes may live in their own file beside it, `wiki/tasks/V3/log.task`, so the Epic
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
output, agent decisions and `brief`. `edit @epic.V3 --now --text note=...` appends to `V3.log` when it exists, else to
the log when it holds notes or the Epic file holds none (creating `V3.log` if needed), and to the Epic
file when that still holds notes and the log holds none (a legacy Epic). To move a legacy Epic's
notes, cut every `note` block from `epic.task` into `log.task` under its `log ID` line.

`wk check` fails when an Epic has notes in both files (`EPIC_NOTES_IN_BOTH`), when the
header names another Epic (`EPIC_LOG_ID_PATH_MISMATCH`), when the log holds anything but notes
(`EPIC_LOG_FIELD`) and when its folder has no `epic.task` (`EPIC_LOG_WITHOUT_EPIC`). A note
records what was true when it was written, so a dangling link in any Epic note, in the log or a
legacy `epic.task`, record, code or skill, is a warning, not an error; it is still listed by
`refs --dangling`. A note added with `edit` must link what exists when it is written: `edit`
refuses a link it adds to a note that resolves to nothing, while older notes' stale links do not
block it. Links from notes count as incoming links: their targets are not orphans, and a
tombstoned Task a note links is not cleaned up. `log.task` outside `wiki/tasks/<ID>/` is not discovered.

A code span holds no links, so `` `@task.V3.T109` `` is plain text: not indexed, not navigable in the
editor, and left behind by a rename. `wk check` warns `CODE_SPAN_LINK`, on stderr and in `warnings`
of `--json`, when a span is exactly one link to a record that exists; write the link without the
backticks. A span that shows syntax (`` `@kind.name` ``), names nothing that exists or holds a command
stays quiet, and the warning never fails check.

`wk check --fix` writes those links without their backticks in one locked transaction (a file edited
meanwhile makes the whole fix fail, never half-apply), then checks as usual. Without `--fix`, `check`
ends its warnings with `N of these warnings are auto-fixable: run wk check --fix.` when any can be fixed.
A span whose neighbours would join the link once the backticks go (`` `@task.V3.T1`s ``) is neither
warned nor fixed. `--fix` does not combine with `--commit`.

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

`wk edit @phase.V3.P1 --file description=card.md` replaces or adds the card;
`--now --text comment=TEXT` (or `--set comment=TIMESTAMP --file comment=PATH`) appends a comment
before `tasks`. Fields out of order
are `PHASE_FIELD_ORDER`; a bad timestamp is `PHASE_COMMENT_TIMESTAMP`.

## Links in prose

`wk check` also resolves the `@…` references written in prose: titles, Plan goals and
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
`code:src/core/turn.ts#admit`. `wk check` fails when the file is missing or outside the
repository, LINE is past its end, or it does not contain TEXT (`UNRESOLVED_CODE_LINK`).

`code:PATH?` links to a file a Task will create: the path must stay inside the repository, the
file need not exist yet, and neither LINE nor TEXT applies. Drop the `?` once the file exists, so
the link is checked.

### Skill links

`skill:NAME` links to an installed skill and `skill:NAME#heading` to a heading in it, written as its
slug (`skill:policy-testing#audit-a-suite` for "Audit a suite"). Skills are found through the
ordered `skills` array in `wiki/config.json`, a list of skill-library roots; the first root that has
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

- `wk refs @plan.Road.O1` (any id: `@plan.ID[.O1]`, `@epic.ID`, `@task.EPIC.T1`,
  `@spec.ID.R1`), `wk refs code:src/turn.ts[#admit]` or `wk refs skill:NAME` lists every
  link to it, relationship fields and prose, with file and line. A whole `@spec.ID` keeps its typed
  incoming and outgoing relationships; add `--links` for every link to it.
- `wk refs --dangling` lists links to nothing and exits 1 when there are any.
- `wk refs --orphans` lists objects nothing links to: a report, never a failure. An Epic
  with phases contains its Tasks and is not an orphan.

Both report even when `wk check` fails. Editor diagnostics come from the incremental
workspace validator and do not include prose, code or skill links; `edit` checks every link it
adds, code and skill links included.

### Markdown records

Every `.md` file under the records folder is read: its `@` links, `code:` links and `skill:` links
resolve and dangle exactly as in `.plan` and `.task` prose, and code spans, fences and HTML comments (one line or several) are ignored; a `-->` with no open comment is prose.
Markdown outside the records folder is never read. A file with frontmatter is a **Markdown record**:

```md
---
proposal rules
status merged 2026-11-20 [@plan.Road]
    accepted user 2026-11-20
    proposed 2026-11-19
description One rule for retrying idempotent calls on machines.
supersedes @proposal.old
---
# Rules on machines
```

- **Frontmatter** holds metadata only. The first line is `<kind> <name>` (name: a letter, then
  letters, digits and hyphens); `status <value> [<judge>] <date> [<links>]` is the current status
  with earlier steps indented under it, newest first; `supersedes @<kind>.<name>` names the record
  it replaces; `description <text>` is one line saying what the record decides or asks (required of every proposal) (written
  once, after `status` and its history, free text to the end of the line). The agenda record line,
  `wk list <kind>` and the header of `wk show` print it in place of the H1 title (the title when there is
  none), and `--json` gives it as `description` on records. `wk edit @kind.name --set description=TEXT`
  writes or replaces it. `wk lint` asks every proposal, at any status, for one with the finding
  `RECORD_DESCRIPTION_MISSING` (never a `wk check` error) (`check` reports a record that supersedes itself as `MARKDOWN_SUPERSEDES_SELF` and one of
  another kind as `MARKDOWN_SUPERSEDES_KIND`). A leading byte-order mark is ignored when reading and kept
  when writing. The title is the first H1. The file name never matters: moving a file breaks no link.
  `MARKDOWN_FRONTMATTER` is an unknown line, a missing closing `---` or a first line that is not
  `<kind> <name>`; `MARKDOWN_NAME_INVALID` a bad name; `MARKDOWN_NAME_DUPLICATE` a name used twice
  within a kind (both files named; the same name under two kinds is fine).
- **Kinds** are declared in `wiki/config.json`: `"kinds": {"proposal": {"status": ["draft", ...]},
  "convention": {}}`. With no `kinds`, the defaults are `proposal` (draft, proposed, accepted,
  partial, rejected, superseded, merged, withdrawn), `review` (open, resolved), `questions` (open,
  answered), and the living kinds `revisit`, `convention` and `page`; with `kinds`, exactly those
  exist. `areas` is the list of commit areas. A kind named `plan`, `epic`, `phase`, `task`, `spec`
  or `log`, or `kinds` or `areas` of the wrong shape, is `WORKFLOW_CONFIG`. An undeclared kind is
  `MARKDOWN_KIND_UNDECLARED`; a status outside the kind's list or a date that is not on the calendar
  is `MARKDOWN_STATUS_VALUE`; a kind with a list and no `status` line is `MARKDOWN_STATUS_MISSING`;
  a living kind with one is `MARKDOWN_STATUS_UNEXPECTED`; a step dated after the line above it is
  `MARKDOWN_STATUS_ORDER`.
- **Document links:** `@proposal.rules` links the record by kind and name, `@proposal.rules#two-rule-kinds`
  one of its items, and `@#two-rule-kinds` an item of the same file (a bare `#fff` or `#123` is
  prose). A `@kind.name` token is a link only when the kind is declared. A dangling one is
  `UNRESOLVED_PROSE_REFERENCE`. `wk refs @proposal.rules` lists links to the record and to its
  items; `wk refs @proposal.rules#slug` links to that item only. `wk refs --orphans` also lists
  named records nothing links to, never items or unnamed files.
- **Tags** mark a decision, deferral or question: `[<verb>: <judge>? <YYYY-MM-DD>(; <detail>)?]`
  after a heading or a bold lead term (`- **Two rule kinds** [decided: user 2026-11-20]: text`). The
  verbs are `proposed`, `decided`, `accepted`, `rejected`, `deferred`, `reopened`, `answered`,
  `dropped` and `open`; the judge is `user` or `agent <role>` and may be left out only on `open` and
  `proposed` (`TAG_JUDGE`). A tag is parsed only outside code spans, fences and HTML comments, with a known verb and
  an ISO date, and with no `(` after the `]`; other brackets are prose. A date off the calendar is
  `TAG_DATE`; a tag with no heading or bold term, or in a table row, is `TAG_NO_ITEM`; a second tag on
  one item's line is `TAG_MULTIPLE_ON_ITEM`; an agent `decided` without `Why:` and
  `Reverse:` in its paragraph, or a `deferred` without `Reopen if:`, is `TAG_LABEL_MISSING`; two items
  with one slug in a file are `ITEM_SLUG_DUPLICATE`. A slug keeps Unicode letters and digits
  (`**Ünï cödé**` is `#ünï-cödé`), as `skill:` heading anchors do. A tag on a heading is one item,
  and its text is the heading and the first paragraph under it (not a list, table or fence); bullets
  under it do not become items. In a `.log` note or a `.task` comment the whole note or comment is the item
  (address `<file>@<timestamp>`), and a second tag in it is `TAG_MULTIPLE_IN_NOTE`.
- **Items:** `wk show @proposal.rules` prints the record's kind, name, title and current status, then
  one timeline, oldest first, of its status steps (of one date the step lower in the frontmatter is
  the older) and the commits that name it (see Git), and the records linking to it; `--items` prints
  one row per tagged item instead (address, verb, judge, date, detail, first line of text). Text
  prints with its real line breaks; other terminal control characters are escaped. `wk show @proposal.rules#two-rule-kinds` prints one item: its tag, text,
  `file:line`, its history across commits and its backlinks. With `--json` the payload key is
  `record` (`kind`, `name`, `title`, `description`, `filePath`, `status`, `history`, `supersedes`, `items`,
  `backlinks`, `commits`) or `item`. An unknown record is `QUERY_NOT_FOUND`, exit 1.
  `wk show wiki/tasks/Road/Road.log@2026-11-09T04:02:00Z` takes the address `status --decisions` prints for a
  decision in a `.log` note or `.task` comment and prints that note or comment as an item: its tag, text and
  `file:line`, with `--json` under `item`. An address that names no tagged note or comment, or no `Decision (judge, date):` lead-in, is
  `QUERY_NOT_FOUND`, exit 1.
- **Lists:** `wk list proposal [--status S] [--since DATE] [--text T]` lists the records of a
  declared kind (`--since` filters by the date of the current status, `--text` by name or title; a
  `--status` the kind does not list is `MARKDOWN_STATUS_VALUE`, exit 1);
  `--json` has the `records` payload (`kind`, `name`, `title`, `filePath`, `status`). `wk list defer`
  lists every item whose tag is `deferred`, with its `Reopen if:` text, and `wk list question [--open]`
  the `open` and `answered` items (only `open` with `--open`); both print each item's detail (a
  recommendation or an answer), and `--text` filters by address, text and detail; `--json` has the
  `items` payload. An
  undeclared kind is `QUERY_NOT_FOUND`, exit 1. `wk status --decisions --about REF` keeps the decisions
  whose paragraph links `REF`. `wk brief @task...` adds `Documents` (the `.md` records that link the
  Task, each with its current status), `Decisions` and `Questions` (tagged items whose paragraph links it) when there are any.
- **Writing:** `wk edit @proposal.rules --status accepted --by user [--into @plan.Road]` writes
  `status accepted user <today>` (links in brackets) and moves the old `status` line under it as the
  newest history step, byte for byte. `wk edit @proposal.rules#slug --tag decided --by user
  [--why T] [--reverse T] [--reopen-if T] [--recommend T] [--answer T]` writes the tag after the
  item's bold lead term (or at the end of its heading), or replaces the tag it has, dropping its
  detail. A label given replaces the label the item's paragraph already has, else goes on a new line
  after the item's own text, indented like its continuation lines; the tag's line is never reflowed.
  Moving a tag off `deferred` removes `Reopen if:`, and off an agent `decided` removes `Why:` and
  `Reverse:`. A `decided: user` item is changed only with `--by user` (`EDIT_USER_DECISION`); a
  judge that is not `user` or `agent <role>` is `TAG_JUDGE`. `--recommend A` (with `--tag open`)
  writes the detail `recommend A`, and `--answer A` (with `--tag answered --by user`) writes
  `[answered: user <today>; A]`; `--tag answered` without `--answer` is `TAG_LABEL_MISSING`; an `--answer` or `--recommend` holding `[`,
  `]` or a line break is `TAG_DETAIL_INVALID`.
  `wk link @proposal.new @proposal.old --type supersedes` writes `supersedes @proposal.old` after the
  last history line (else after `status`, else after the kind line), and `wk unlink` removes it; a
  target that is not a declared Markdown record is `EDIT_TARGET_NOT_FOUND`, the record itself is
  `EDIT_SELF_LINK`, a record of another kind is `EDIT_KIND_MISMATCH`, and a record that already
  supersedes another is refused naming it (`unlink @proposal.x first`). Every write changes only those
  lines and keeps the file's line endings;
  an edit that would introduce a check diagnostic (a status outside the kind's list, a missing
  `Why:`, a status on a living kind) is refused with that code and the file stays unchanged. Today is
  the date of the command's clock.
- **Lint and format:** `wk lint` adds `TAG_NEAR_MISS` (a bracket that starts like a tag and holds a
  date-shaped word, such as `[decided user 2026-11-20]` or `[decided: user 20-11-2026]`),
  `DECISION_LEAD_IN` (the old `Decision (judge, date):` spelling, in `.md`, `.log` and `.task` files) and
  `STATUS_ITEMS_MISMATCH` (every tagged item accepted or decided while the document is `proposed`) and
  `STATUS_IN_BODY` (a `**Status (date):**` line left in a record's body; status belongs in the
  frontmatter).
  `wk format` writes the canonical frontmatter (single spaces, history indented four spaces,
  links joined by `, `) and tag spelling (`[decided: user 2026-11-20]`); text in code spans, fences
  and table rows and files without frontmatter keep their bytes, apart from table alignment.
- **Git:** `wk show @proposal.rules` lists the commits whose `Refs:` trailer names the record
  (`record.commits`: `hash` (7 characters), `date`, `subject`, oldest first) among the status steps, by
  date. The trailer is git's own: `wk` reads it with `git log` trailer formatting, so only the final
  trailer paragraph counts and `#` comment lines never do; `Refs: @proposal.rules @plan.Road` or
  comma-separated, an item link such as `@proposal.rules#slug` also names the record. `wk show
  @proposal.rules#slug` adds `history`: each commit that changed any line of the item (found with
  `git log -L` on the item's lines as committed, following the file across a rename), oldest
  first, with the tag it carried there (`{ hash, date, tag }`). `wk lint` adds
  `USER_DECISION_REWORDED` when a `decided: user` item has different text than in the oldest commit
  of its history that carries the same tag (so a reword stays flagged after later unrelated
  commits); whitespace is collapsed first, so rewrapping is not rewording, and a new tag date is a
  new decision. Outside a git repository `show` prints no commits and no history and
  warns (`warnings` in `--json`), exit 0. All git runs go through one module with a timeout and an
  argument array, from the repository root, which may be a subdirectory of the git top level.
- **Commit check:** `wk check --commit FILE` (for a commit-msg hook) checks one commit message instead
  of the repository: when `wiki/config.json` has `areas`, the subject must start `<area>:` with a
  listed area (`COMMIT_AREA`; subjects starting `Merge `, `Revert `, `fixup!`, `squash!` or `amend!`
  are skipped), and every link of the `Refs:` trailer must name an existing record or item
  (`UNRESOLVED_PROSE_REFERENCE`). Lines starting `#` are comments and are ignored. Without `areas`
  any subject passes; a message with no `Refs:` passes. A message with nothing but blank and `#`
  lines is `COMMIT_EMPTY`; a message file that does not exist is exit 1 with a one-line message.
- **Migration:** `wk migrate docs --kind KIND [--dry-run] PATH...` converts old-style Markdown files
  (files or folders under the records folder) that have no frontmatter into records of KIND. It is best
  effort: what it cannot convert to a valid result it reports as `file:line: reason` and leaves
  unchanged, the repository it leaves passes `wk check`, and a second run changes nothing. `--dry-run`
  prints the plan and writes nothing; `--json` has `written`, `changes` (`path`, `from`, `edits`) and
  `reports` (`filePath`, `line`, `message`).
  - **Name and file:** `rules-2026-11-20.md` becomes `2026-11-20-rules.md` with `<kind> rules`; a file
    with the date at the start or no date keeps its name; a date in the middle of the name, a name
    that is not valid, or a name that would duplicate another (reported on every file that clashes)
    is reported and not touched.
  - **Status** (kinds with a status list only; a living kind never gets one): a title parenthetical
    gives the first step (`(proposed, D)`, `(D, proposed)`, `(accepted, D)`; `(proposed)` takes the
    file's date; words that are neither stay in the H1: `(2026-11-17, proposed, ideas only)` leaves
    `(ideas only)`); a title with no status gives `proposed` (else the list's first value) with the
    file's date. `**Status (D):** acted on: …` is read clause by clause (a clause ends at `;` or at a
    comma before another verb): `superseded by NAME` (a record name, or an old file stem such as
    `rules-revised-2026-11-19`, resolved to the record's name) becomes `superseded D` and the
    successor gets `supersedes`; `adopted as`, `folded into`, `merged as`, `decided by`, `decided in`,
    `built by` or `applied for` followed by words that hold links (`@` or `code:` links, or the file
    name of a migrated record) becomes `merged D [links]` over the first step; `accepted as WORDS
    (the user, D2)` or a trailing `(the user, D2)` adds an `accepted user D2` step. The converted line
    is removed. Any other Status line, or sentence, is reported with its text quoted and kept.
  - **Decisions:** `(the user, D)`, `(user, D)`, `(agent, D)`, `(agent: ROLE, D)` and `(orchestrator,
    delegated by the user, D)` after a bold lead term or on a heading become `[decided: JUDGE D]`,
    with text after the date going to the detail (`(the user, D: Q4 A)` and `(the user, D, Q16 B;
    built by @task.X.T1)` give `; Q4 A` and `; Q16 B; built by @task.X.T1`). In a
    `.log` note or a `.task` comment in the chosen paths, `Decision (user|agent, D): text` becomes
    `[decided: JUDGE D] text`. Reported and kept: an agent decision without `Why:` and `Reverse:`, an
    undated marker, a marker whose date is not a date (the report quotes it), a bold block marker such
    as `**Decided (the user, D):**`, a marker with no bold term, a duplicate slug, a note with several
    decisions.
  - **Links:** `code:PATH.md` links to a migrated file become `@kind.name` in every `.task`, `.log`,
    `.plan` and `.md` file under the records folder (not only the chosen paths), also in a status
    bracket; relative Markdown links to a renamed file get its new path; a relative link to a missing
    file is reported. A file whose old path a link that cannot be rewritten (an anchored `code:` link, a
    `.spec`) still names is left unchanged and reported. Plain-text mentions of a renamed file's old
    path or file name are reported, not rewritten.
  - **Format:** every file the migration changes is written in `wk format`'s canonical form, and no
    other file is touched, so `wk format --check` finds no new diff after it.
- **Export and import:** `wk export` carries every Markdown file under the records folder with its
  path and full text, and `wk import` recreates it byte for byte, line endings and a missing final
  newline included.

## Status

`wk status [--json] [--root DIR]` shows a derived home view, never stored: each Epic with its
status, its in-progress Tasks first (`in progress: @task.V3.T4 ...`), its loop (`skill`) and its
last three notes; warnings (such as an unverified Epic pin); the count of decisions agents made;
the ready queue (when the repository checks clean); and counts of dangling links and orphans. A
decision is a `[decided: ...]` tag (see Markdown records) or prose written by the older convention
below; the prose form is found, never checked. The lead-in may be bold, and `Why:` and `Reverse:`
may be paragraphs of their own:

```text
Decision (agent, 2026-11-09): reset per record, reported per definition.
Why: resetting records that still decode loses data for no safety gain.
Reverse: reset every record of the definition; one rule in the boot.
```

Nothing tracks whether the user has read a decision: the user may overturn one at any time.

`wk status --json` lists every agent decision in `agentDecisions` with its `address`, `verb` and
`judge`, every `open` tag in `openQuestions`, and the proposals whose status is `accepted` or
`partial` in `acceptedNotMerged`. `wk status --decisions` prints one line per agent decision (address,
judge, date and the first line of its text cut to 100 characters; `wk show ADDRESS` prints the whole
item); `--by user|agent|all` widens or narrows whose, and `--since DATE` keeps those dated on or after DATE.
With `--json` the listing is the `decisions` payload.

## Briefing a lead

`wk brief @task.EPIC.T1 [--check] [--json] [--root DIR]` prints, read-only, what a lead
needs for one Task, in this order:

1. **Phase**: the phase card (description and comments) with its `file:line`, without the Tasks.
2. **Task**: what `show @task` prints, with the Task's `file:line`.
3. **Links**: one line per Spec or Plan record or item the Task links, in its relationship fields
   (`derives_from`, `satisfies`) or its prose, and per Spec whose relationship field links the
   Task (`spec-trace`): its id, `file:line`, how it is linked and a short title (at most 100
   characters), never its body. Open one with `wk show @spec.ID.R1` or `wk show @plan.ID.O1`. An
   object inside a listed whole record is not repeated.
4. **Constraints**: the bullets of the Epic description's `## Constraints` section whose scope
   covers the Task's phase. Each parenthesis holding a `;` gives a scope, the text after its last
   `;`, as in `(the user, 2026-11-09; P3 to P10)`: `whole run`, a phase (`P4`), a range
   (`P3 to P10`), or a list of them (`P3, P4`). A bullet with several such parentheses covers the
   phase when any of them does; phases compare in id order (`P2` before `P10`). A bullet with no
   scope, or with one that cannot be read (a reversed range among them), is always included and
   marked `(scope not read; included)`.
5. **Notes**: the Epic's notes (from `log.task` or a legacy `epic.task`) that link the Task, an
   item of section 3, the whole Spec or Plan of a listed object, or an object inside a listed
   whole record, one line each: time, `file:line` and the note's first sentence (cut at 120
   characters). `wk show @epic.ID --notes all` has the full text.

In `--json` the `specs` items carry `id`, `via`, `filePath`, `line` and `title` (no `text`), and
each note's `text` is that one line.

Record links from the Task that resolve to nothing are listed under **Missing**; `--check` exits
1 when there are any. The brief is built even when `wk check` fails (`valid: false` in
`--json`); a reference that names no Task exits 1.

## Readability lint and Markdown tables

Queries (`list`, `show`, `next`, `refs`) use a running `specd` daemon only when it runs this same
build of the package (the same `dist/specd-server.js`, not rebuilt since the daemon started); any
other daemon is ignored and the query runs in-process. `WK_NO_SPECD=1` skips daemons altogether.

`wk agenda [@ID|PATH] [--open] [--proposed] [--decisions] [--since DATE] [--full] [--limit N|--all]
[--json] [--root DIR]` is one read-only view of what needs a judge, grouped by record: every `[open]`
item with its recommendation (the `recommend X` detail) and every Markdown record whose status is
`proposed`: what waits on the user. Agent decisions (`[decided: agent ...]`) show only with
`--decisions`, dated on or after `--since` (default 7 days before today); plain `wk agenda` counts the
ones it leaves out in its totals line (`... 3 agent decisions since DATE: wk agenda --decisions`), and
`--json` gives that count as `hiddenDecisions`. `wk status --decisions` is unchanged. A record is a Markdown document, or the file of a `.log`, `.task`, `.plan` or `.spec` for
items in notes and prose fields. A note or comment is a record under the id `wk show` takes: `@task.E.T1`
for a Task comment, `@phase.E.P1` for a phase comment, `@epic.E` for an Epic note (two entries of one file with the
same timestamp stay under the file's path); its items print that id. Text is one line per record, `ADDRESS  TITLE  COUNTS` (for example
`2 open, proposed, 1 decided`), under a totals line, and a last line says where the items are. The items
show when a record is named, each as one line `open  DESCRIPTION  recommend X  ADDRESS` (`decided JUDGE DATE  DESCRIPTION  ADDRESS`). The
description is the item's bold `**…**` lead or heading, else the first sentence of its whole text joined across
wrapped lines, cut to 120 characters with `…`; `--full` adds the whole text under each line. `--json` keeps the
full `text` and adds `description`. `wk show ADDRESS` reads one item; the
last line of such a text says so.

- `@ID|PATH` keeps the records it names: a Markdown record's address (`@proposal.rules`), a kind
  (`@proposal`) or a path prefix (`wiki/tasks`), matching whole segments, so `@proposal.retry` does not
  match `@proposal.retry-two`. A Task comment, phase comment or Epic note is named by its id (`@task.E.T1`, `@phase.E.P1`,
  `@epic.E`) or its file path; an item id (`@proposal.rules#slug`) names no record. A named agenda shows each record's items. No match prints
  `Nothing needs a judge (under REF) ...` and exits 0.
- `--open`, `--proposed` and `--decisions` keep those kinds of entry only; together they keep the union.
  With no kind flag the kinds are open items and proposed records. `--decisions` lists each decision as one
  line under its record. The pointer in the totals line repeats `--since` and the `@ID|PATH` you gave. A
  record left with nothing is dropped, and the totals line counts what is kept and names the filters
  (`Needs a judge (--open): ...`).
- `--limit N` and `--all` follow the output budget above: 50 records in text, the rest named in a footer.

`--json` gives `since` and `records` (`address`, `title`, `description` (the frontmatter line, when
written), `filePath`, `proposed`, `open[]`, `decisions[]`; each item has `address`, `date`, `text` in
whole, `description`, `filePath`, `line`) after the same filters as text, so plain `--json` has no
decisions: `hiddenDecisions` counts the ones left out. It is complete otherwise, unless `--limit N` is
given (then `total`). Derived, never
stored.

`wk edit` wraps the file it writes to 120 columns when its text leaves a line over that limit.

`wk lint [path] [--json] [--root DIR] [--strict]` reports advisory
findings for Plan decisions without descriptions, session residue, Plan object
IDs out of numeric order, and Markdown table cells longer than 60 characters
under `workflow/`. In `.plan`, `.task` and `.spec` files it also reports lines over 120
characters (`LINE_TOO_LONG`; `wk format --write` wraps them) and a Plan or Spec link followed by
item ids written as plain words, such as `@spec.Restore (R3)`, `@plan.Testing.O1 to O4` or
`@plan.Pending D8` (`LINK_ITEM_IDS_AFTER_RECORD`): only the link counts, so the ids link nothing;
write `@spec.Restore.R3`. Table rows are exempt from the 120-character line limit, so a
wide table of short cells is not a finding. The optional positional path selects the repository root
and cannot be combined with `--root`. Lint is read-only and does not change
`wk check` results. Findings exit 0 by default; `--strict` exits 1 when
findings are present, except `info` findings, which never fail it. Usage errors exit 2.

`wk lint` also reads across records: `RECORD_DESCRIPTION_MISSING` (a proposal, at any status, with no
`description` frontmatter line), `STATUS_DRIFT` (a Markdown record still `proposed` that a Task,
Plan or Spec line links and says was built, merged or accepted, with no not, never, until, yet or
unless before the word and no waits, pending or owed in its sentence, or that another record
`supersedes`), `QUESTION_MAYBE_ANSWERED` (an `[open]` item that a newer record or note links by its
slug; newer means its oldest status step or timestamp, read as a local date, is on or after the item's
tag date; a line that says the item is open, waits on it or is unsettled does not count) and
`TAG_NO_ITEM` (a tag in a `.plan`, `.task` or `.spec` field with no heading or bold lead to hold it).
Seams are a convention: a record may list `- **Offers** \`Name\`: ...` and
`- **Needs** \`Name\` from @kind.name: ...` items; `SEAM_UNMATCHED` reports a Needs naming a record
with no Offers of that name, and `SEAM_UNUSED` (severity `info`) an Offers nothing needs. An Offers
lives only in a Markdown record, so a Needs naming a Plan, Epic, Task or Spec address, such as
`@plan.Road.O1`, is `SEAM_NOT_MARKDOWN`.

`wk format --check` and `wk format --write` also align GFM table
cells and separator rows in ordinary Markdown files under `workflow/`. They
preserve fenced code blocks and do not apply table formatting to fenced-Spec
Markdown. Table formatting uses the existing format validation and transaction
behavior.

`wk status --decisions` prints one line per agent decision: its address, judge, date and the start
of its text.

## Questions as blockers, superseded records and tags in records

A Task's `blocked_by` may name a Markdown item, `@kind.name#slug`, beside Task references. The Task
is not ready (`wk next`, `wk list task --ready`) while the item's tag is `open` (or `proposed`,
`deferred`, `reopened`), and ready once it is `answered`, `decided`, `accepted`, `rejected` or
`dropped`; `wk show @task... --why` names the item. A missing item is a dangling link.
`wk link @task.EPIC.T1 @kind.name#slug --type blocked-by` adds the item beside the Task's other blockers, and
`wk unlink` removes it.

A Plan, a Task or a Spec may have status `superseded`; readiness treats a superseded Task as closed,
like `done`, and a Spec's `superseded` may keep `open_by` evidence (`COVERAGE_OPEN_STATUS` applies only
to a Spec that is neither `proposed` nor `superseded`).

`wk edit @plan.ID|@task.EPIC.T1|@spec.NAME --status superseded --into @REPLACEMENT` writes the status
and `superseded_by @REPLACEMENT` on the line after it. The replacement is any declared address: a Plan,
Epic, Task, Spec, Markdown record (`@proposal.name`) or one of its items (`@proposal.name#slug`); one
record may replace many. The link is written in the replaced record, and its direction is the
replacement's `supersedes`: `wk show` prints `Superseded by:` on the old record and `Supersedes:` on
the replacement, and `wk refs` lists the link both ways (for a Spec, as `supersededBy` in its
incoming and outgoing references). `--status` with another value removes the link; `--status
superseded` alone keeps it. `wk check` refuses `superseded_by` on a record whose status is not
`superseded` (`SUPERSEDED_BY_STATUS`), a replacement that is the record itself (`SUPERSEDED_BY_SELF`)
and one that does not resolve (`SUPERSEDED_BY_UNRESOLVED`). `wk link --type supersedes` still links
Markdown records only; a Markdown record writes what it replaces in its own `supersedes` line.

Inline tags are read in the prose fields of `.plan`, `.task` and `.spec` files as in Markdown records:
an item is a heading or a bold lead term carrying a tag, with the same required labels. An item's
address is its owner's address and its slug: `@plan.ID#slug` (the goal), `@plan.ID.O1#slug` (an
object), `@epic.ID#slug`, `@phase.EPIC.P1#slug`, `@task.EPIC.T1#slug` (its description, acceptance and
deletion reason), `@spec.NAME#slug` (any line of the Spec). The slug is the lead term's, as in a
Markdown record, and is unique within its owner; the same slug under two owners is two items. They
are found by `wk status --decisions`, `wk list question` and `wk agenda`.
`wk show @plan.ID|@plan.ID.O1|@epic.ID|@phase.EPIC.P1|@task.EPIC.T1|@spec.NAME --items` lists a
record's items, and `wk edit @task.EPIC.T1#slug --tag decided --by user [--why T] [--reverse T]
[--reopen-if T] [--recommend T] [--answer T]` changes one with the rules of a Markdown record's tag.
The edit changes only the item's own lines: a line it changes keeps its indentation, and a `Why:`
line it adds takes the item's. A tag whose term and tag are on different wrapped lines is not found.
Dates that `wk edit` stamps are the local date of the command's clock.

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

An edit is checked as `wk check` would check the result, and only diagnostics the edit
introduces refuse it. Each names the flags of the field it comes from (the field whose block holds
it in the proposed file), for example
`wiki/tasks/V3/epic.task (--set note, --text note): UNRESOLVED_PROSE_REFERENCE: ...`, instead
of a line that exists only in the proposed text; a diagnostic from no edited field keeps its
`file:line`. Diagnostics the repository already had do not block the edit: they print as one
warning on stderr (`preexistingDiagnostics` in `--json`). Every diagnostic prints once.

Refusals and errors go to stderr; with `--json`, the result (including a usage error, as
`{"ok": false, "error": {"code": "USAGE", ...}}`) goes to stdout. This holds for `edit`,
`create`, `link`, `read` and `open`.

## Opening a phase

`wk open @phase.EPIC.P1` turns every `draft` Task of the phase `open` in one checked write
and reports how many (`Opened 8 draft Tasks in @phase.V3.P4: T16, ...`). Other statuses are left
alone; a phase with no draft Task writes nothing. It is refused unless the repository checks clean
and the Epic is `active`, because a draft Epic's work waits for the user's approval.

## What show, next, list and refs print

- `show @proposal.rules` and `show @proposal.rules#slug`: a Markdown record or one of its items (see
  Markdown records). `show FILE@TIMESTAMP`: one note or comment, by the address `status --decisions` prints.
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

| Command                                                                                                                                                                                       | Can do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Cannot do / limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wk init [--dir NAME] [--root DIR] [--json]`                                                                                                                                                  | Create missing `workflow/`, `wiki/plans/`, and `wiki/tasks/` directories. Reports which directories were created and whether `wk.config.json` was written.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Root must already exist as a real directory. Refuses symlinks and non-directory paths. Does not create Plans, Tasks, or Specs and does not overwrite authored artifacts.                                                                                                                                                                                                                                                                                                                                          |
| `wk check [path] [--fix] [--commit FILE] [--limit N\|--all] [--json] [--root DIR]`                                                                                                                                                   | Validate one repository, including artifact structure, references, graph rules; report diagnostics. The optional positional path is an alternative to `--root`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Read-only unless `--fix` is given: it does not format files, or repair diagnostics; `--fix` writes only the auto-fixable warnings (`CODE_SPAN_LINK`). Positional path and `--root` cannot be combined. The root must already exist as a real directory.                                                                                                                                                                                                                                                                                                                                                     |
| `wk lint [path] [--json] [--root DIR] [--strict]`                                                                                                                                             | Report advisory Plan and Markdown findings.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Read-only; `--strict` exits 1 when findings are present. Positional path and `--root` cannot be combined.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `wk agenda [@ID\|PATH] [--open] [--proposed] [--decisions] [--since DATE] [--full] [--limit N\|--all] [--json] [--root DIR]` | What needs a judge, one line per record: open items with recommendations and proposed records; recent agent decisions with `--decisions`; items (one line each) when a record is named, whole with `--full`. | Read-only; `--since` defaults to 7 days; text stops at 50 records. |
| `wk list task [filters]`                                                                                                                                                                      | List task summaries with their phase and a total; `--blocked` adds unresolved blockers; filter by `--text`, `--status`, `--epic`, `--phase`, `--assignee`, `--priority` (`low`, `medium`, `high`, `max`), `--label`, `--ready`, or `--blocked`.                                                                                                                                                                                                                                                                                                                                                                                            | No pagination or explicit sort controls. `--ready` and `--blocked` cannot be combined. Unknown `--epic` or `--status` values are errors. Every query first validates the full repository and returns no partial rows for an invalid repository.                                                                                                                                                                                                                                                                   |
| `wk list epic [--text TEXT] [--status VALUE] [--epic ID]`                                                                                                                                     | List Epic summaries, optionally matching text, status, or Epic ID.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Task-only filters (`--phase`, `--assignee`, `--priority`, `--label`, `--ready`, `--blocked`) do not apply. No pagination or explicit sort controls.                                                                                                                                                                                                                                                                                                                                                               |
| `wk list spec`                                                                                                                                                                                | List Spec summaries.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Spec listing accepts no filters. Every query validates the full repository and returns no partial rows for an invalid repository.                                                                                                                                                                                                                                                                                                                                                                                 |
| `wk show REF [--tree\|--why]`                                                                                                                                                                 | Show one canonical `@task.Epic.T1`, `@phase.Epic.P1`, `@epic.Epic`, or `@spec.ID` reference. Also `@plan.ID`, and one item with its place: `@spec.ID.R1`, `@plan.ID.O1`. Prints the fields readably (Task: file, set fields, description, acceptance, comments; Epic: description, loop, last notes). `--tree` shows task, phase, or Epic hierarchy; task `--why` explains readiness and blockers.                                                                                                                                                                                                                                         | One reference per call. `--tree` and `--why` are mutually exclusive; `--why` applies only to task references.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `wk brief @task.EPIC.T1 [--check]`                                                                                                                                                            | Print what a lead needs for one Task: its phase card, the Task as `show` prints it, one line (id, `file:line`, how linked, title) per Spec or Plan item it links (and Specs that link it), the Epic's `## Constraints` bullets whose scope covers its phase, and one line per Epic note that links it or those items.                                                                                                                                                                                                                                                                                                                      | Read-only. One Task per call. A constraint scope it cannot read is included, never dropped. `--check` exits 1 when a linked record is missing.                                                                                                                                                                                                                                                                                                                                                                    |
| `wk refs ID [--links]`, `wk refs --dangling`, `wk refs --orphans`                                                                                                                             | Show every link to an id, `@phase`, `@epic`, `code:` or `skill:` target, each once at its physical line, sorted; a phase or Epic collects links to its Tasks. A whole `@spec.ID` shows its typed references unless `--links`.                                                                                                                                                                                                                                                                                                                                                                                                              | `--dangling` exits 1 when links resolve to nothing; `--orphans` is a report. Every query validates the full repository and returns no partial rows for an invalid repository.                                                                                                                                                                                                                                                                                                                                     |
| `wk next [--epic ID]`                                                                                                                                                                         | Return the highest-priority currently ready task, optionally within one Epic, after any in-progress Task; with none ready, say why (counts by status, blocked, Epics not active). Tie-breaking is deterministic.                                                                                                                                                                                                                                                                                                                                                                                                                           | Read-only suggestion, not a claim/lock/queue operation. It returns at most one task and does not record history. An unknown `--epic` is an error.                                                                                                                                                                                                                                                                                                                                                                 |
| `wk create plan --id ID --set title=... --file goal=PATH\|-`                                                                                                                                  | Create a Plan at `wiki/plans/ID.plan`; optional `--set status=...` and `--path wiki/plans/project-1/ID.plan`. Nested parent directories are created transactionally. The repository-relative path must remain under `wiki/plans`, use safe segments, and end in the matching `ID.plan`; symlink ancestors and existing targets are refused. Logical identity remains `@plan.ID`. The whole proposed repository is checked before transactional write.                                                                                                                                                                                      | The argv form exposes only title/status and goal text. It cannot create arbitrary Plan objects or modify an existing Plan. The typed JSON protocol accepts full Plan source and an optional `input.path` with the same path rules.                                                                                                                                                                                                                                                                                |
| `wk create epic --id ID --set title=... --set status=... [fields]`                                                                                                                            | Create an Epic file; supports description, `blocked_by`, and `derives_from` through `--set` or description through `--file description=...`. Validates the proposed graph before writing.                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Does not edit an existing Epic. `--set description` and `--file description` are exclusive. List fields take repeated `--set`, `[a, b]` or `a,b`; other repeated `--set` keys are rejected.                                                                                                                                                                                                                                                                                                                       |
| `wk create phase --epic ID [--id Pn] --set title=...`                                                                                                                                         | Add a titled phase to an existing Epic; can choose the next unused phase ID automatically.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Only creates a phase with a title; it cannot create tasks in the same operation or edit an existing phase.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `wk create task --epic ID --phase Pn [--id Tn] --set title=... --set status=... --set priority=... [fields]`                                                                                  | Add a task to an existing phase. Optional `--set` fields: `labels`, `work_type`, `assignee`, `defer_until`, `parent`, `blocked_by`, `derives_from`, `satisfies`. Description and acceptance text can come from `--file`. IDs can be generated.                                                                                                                                                                                                                                                                                                                                                                                             | Cannot create a task comment or tombstone fields in the create operation. The phase and Epic must already exist.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `wk create spec --id ID --path RELATIVE.spec --set status=... --set basis=... --set location=... [--set derives_from=...] [--set realized_by=...] [--set provides=...] [--file body=PATH\|-]` | Create a Spec; `status`, `basis`, and `location` are required. `derives_from`, `realized_by`, `provides`, and body are optional.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Cannot use absolute paths, traversal, backslashes, protected directories, or an existing target path. It creates only a `.spec` file; fenced Markdown Specs are not create targets.                                                                                                                                                                                                                                                                                                                               |
| `wk edit REF [--set FIELD=VALUE] [--text FIELD=TEXT] [--file FIELD=PATH\|-] [--now]`                                                                                                          | Edit Plan fields `title`, `status`, `goal`; Epic `title`, `status`, `description`, `blocked_by`, `derives_from`, `skill`, `run`, `instructions`, `cadence`, `stops`, `note`; phase `title`, `description`, `comment`; task `title`, `status`, `priority`, `assignee`, `labels`, `defer_until`, `parent`, `blocked_by`, `derives_from`, `satisfies`, `description`, `acceptance`, `comment`, `deleted_at`, `deletion_reason`, `cleanup_when_unreferenced`; Spec `status`, `basis`, `location`, `realized_by`, `derives_from`, `provides`. Multiline text can use `--text` or `--file`; list fields take repeated `--set`, `[a, b]` or `a,b`; nullable fields can be cleared with an empty value. | A Markdown record's `description` frontmatter line is written with `wk edit @kind.name --set description=TEXT` (one line, alone). Does not edit Spec declaration/body text. A Task's relationship fields are edited here as lists or with `link`. `work_type` is create-only. Repeated values are limited to list fields. A comment needs a time (`--now` or `--set comment=TIMESTAMP`) and a body (`--text` or `--file`); so does an Epic note, which is always appended after the existing notes. A refused edit names the flag at fault. A missing Epic field is inserted in its fixed place.                                            |
| `wk link SOURCE TARGET --type TYPE` / `wk unlink SOURCE TARGET --type TYPE`                                                                                                                   | Add or remove one `parent`, `blocked-by` (the target is a Task, or a Markdown item `@kind.name#slug` for a Task source), `derives-from`, `satisfies`, `spec-trace`, or (between Markdown records) `supersedes` relationship. Validates endpoints, relation direction, cardinality, and the resulting repository; link removal also runs eligible tombstone cleanup.                                                                                                                                                                                                                                                                                                                                                                                                | One source-target pair per call; the CLI does not accept grouped-reference sugar such as `@plan.Name.{D1,C1}`. Relation kinds have specific endpoint rules: `satisfies` targets an existing Plan outcome; `spec-trace` links a Spec to a task or Plan.                                                                                                                                                                                                                                                            |
| `wk open @phase.EPIC.P1`                                                                                                                                                                      | Turn every `draft` Task of the phase `open` in one checked write; report how many.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Refused unless the repository checks clean and the Epic is `active`. Other statuses are left alone.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `wk format [path] --check [--indent-width 2\|4]`                                                                                                                                              | Check canonical formatting for `.spec`, fenced-Spec Markdown, `.plan`, and `.task` artifacts, plus GFM tables in ordinary Markdown under `workflow/`; exit 1 when changes are needed. Optional path scopes the result to a discovered artifact. Indentation defaults to four spaces; `--indent-width` accepts `2` or `4`.                                                                                                                                                                                                                                                                                                                  | Every field can span multiple lines. Values wrap at 120 columns with indentation-aligned continuation lines and no visible trailing backslash marker. Blank lines preserve paragraph breaks, and authored hard line breaks remain. Only ordinary Markdown tables under `workflow/` are aligned. Fenced code stays unchanged, and fenced-Spec Markdown keeps its existing formatter path. It analyzes repository candidates before path selection, so unrelated invalid candidates may block a targeted operation. |
| `wk format [path] --write [--indent-width 2\|4]`                                                                                                                                              | Format supported artifacts, validate the proposed repository, and transactionally write changed files with the selected indentation width.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Requires exactly one of `--check` or `--write`. It does not bypass validation or follow symlink targets.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `wk cleanup [--dry-run]`                                                                                                                                                                      | Remove tombstone tasks marked `cleanup_when_unreferenced` after confirming no incoming references remain; dry-run previews.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Does not delete unmarked or still-referenced tombstones. Invalid graph/reference state prevents writes.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `wk migrate spec-refs [--dry-run]`                                                                                                                                                            | Migrate unambiguous legacy Spec references in `.spec` and fenced-Spec Markdown; default mode writes the validated proposal transactionally.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Does not migrate `.plan` or `.task`. Ambiguous/unmapped references (including legacy `implements`/`depends`) or invalid repository state refuse the write.                                                                                                                                                                                                                                                                                                                                                        |
| `wk migrate docs --kind KIND [--dry-run] PATH...`                                                                                                                                             | Convert old-style Markdown files under the records folder into Markdown records: name, status, tags and links; reports what it cannot convert with file and line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Best effort: leaves `wk check` passing, changes nothing on a second run, and writes nothing with `--dry-run`. Takes the kind per run; skips files that already have frontmatter.                                                                                                                                                                                                                                                                                                                                  |
| `wk export [--output FILE]`                                                                                                                                                                   | Export validated `.spec`, `wiki/plans/*.plan`, and `wiki/tasks/*.task` content as a version-1 JSON envelope. Without `--output`, print the raw envelope to stdout regardless of `--json`. With `--output`, write the envelope to the file and print a status result (human or `--json`).                                                                                                                                                                                                                                                                                                                                                   | Does not export Markdown-wrapped Specs, or unrelated repository files; Markdown records under the records folder are exported. Invalid workflow artifacts block export;                                                                                                                                                                                                                                                                                                                                                                                                   |
| `wk import < FILE [--dry-run]`                                                                                                                                                                | Read a version-1 JSON envelope from standard input, preview or create supported artifact files, validate the proposed repository.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | No input file flag, overwrite, or delete mode. Paths must be safe supported artifact paths. Existing differing content and conflicting duplicate paths are refused without partial writes.                                                                                                                                                                                                                                                                                                                        |

`list`, `create`, and `migrate` without a leaf action show usage; they do not
perform a default operation. The `format` command requires an explicit mode.

## Common workflows

Run commands from the repository root or pass `--root DIR`:

```sh
wk init
wk check
wk list spec --root ./another-repository
wk show @spec.CliGuide
wk refs @spec.CliGuide
wk format --check
wk format --write
```

Create a Spec with its body supplied on standard input, then inspect it:

```sh
wk init
mkdir -p specs
wk create spec --id CliGuide --path wiki/specs/CliGuide.spec \
  --set status=proposed --set basis=contract --set location=docs/cli.md \
  --file body=- <<'SPEC'
requirements
    R1
        source CLI package contract.
        must Expose one installed workflow command.
coverage
    @R1   enforced_by package metadata   proven_by [@T1]
tests
    T1 Installs the package in a clean consumer.
SPEC
wk edit @spec.CliGuide --set status=accepted
```

The Spec create operation writes the Spec file. The edit
operation changes metadata; editing declarations and body text is done in the
Spec file itself.

**Prose in `.plan` and `.task` blocks** (descriptions, goals, comments, notes) reads like Markdown:
inside a paragraph a newline is a space, so a wrapped line needs no marker and no trailing space.
A paragraph ends at a blank line; a line that starts a block (a list item, heading, table row, quote
or fence) and a line indented differently stay on their own lines. A line that must end where it
ends carries a visible trailing `\`. `wk format` wraps at 120 columns with no trailing whitespace
and is a pure function of the text, so editors and tools that strip trailing spaces lose nothing.
Old wraps still read once: a trailing space is just a newline, and a two-space line break is read
as `\`; `wk format --write` rewrites them. Inline values (a title wrapped over lines) and `.spec`
files keep the older cue below.

In `.spec` files, formatter continuations carry parser cues without a visible marker. Trailing separator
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

1. `wk COMMAND ... --json` (and other leaf commands with `--json`) runs the
   selected argv command and emits that command's JSON result.
2. `wk --json < request.json` reads one version-1 typed request from
   stdin and emits one versioned response. For example:

   ```sh
   wk --json < request.json
   ```

The protocol operations are `check`; `query.list`, `query.show`,
`query.references`, `query.next`, `query.batch`, `query.links`, `query.status`,
`query.brief`;
`repair.format`, `repair.cleanup`, `repair.migrate.spec-refs`;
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

`wk` is the package's only public executable. The older single-file Spec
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
