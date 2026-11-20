---
proposal wiki-records
status proposed 2026-11-20
---
# Wiki records and the collaboration skill

**Bottom line:** every Markdown file under `wiki/` becomes a record the CLI can find, link and
query, without losing its free prose. A file declares its kind, name and status in a short
frontmatter; decisions, deferrals and questions are short inline tags beside what they are about;
commits link to records through a standard git trailer. A new skill, `collaboration`, teaches how
the user and an agent work through these records, as the attended companion to `build-a-loop`.

Every item below is tagged. `[decided: user 2026-11-20]` is the user's own call in the design
conversation; `[proposed: agent 2026-11-20]` is the agent's recommendation, decided only when the
user accepts this proposal. Section 9 lists what was considered and dropped.

This file is written in the format it proposes.

## 1. What this produces

- **A skill:** `collaboration`, in `skills/suites/workflow/collaboration/` (section 7).
- **Edits to the Workflow suite:** `build-a-loop`, `policy-records`, `interview`, `wk`, `workflow`,
  `DESIGN.md` and `AGENTS.md` (section 7.3).
- **spec-lang language features:** Markdown records, frontmatter, inline tags, document kinds in
  `config.json`, tags in `.log` and `.task` prose (sections 2 to 4).
- **wk CLI features:** Markdown records in the commands that exist (`check`, `refs`, `status`,
  `lint`, `format`, `show`, `brief`, `list`, `edit`, `link`, `migrate`), plus a commit check
  (section 6).

Order: the user approves this proposal; the skill and suite edits are built; the CLI is built
on the user's separate go (section 8).

## 2. Markdown files are records

- **Links anywhere** [decided: user 2026-11-20]. `wk check` resolves `@` links, `code:` links and
  `skill:` links anywhere in a `.md` file under `wiki/`, as it does in `.plan` and `.task` prose.
  Code spans and fences are not links. A `.md` file without frontmatter is still checked for
  links; it just has no identity, so nothing can link to it by name.
- **A name, not a file name** [decided: user 2026-11-20]. A document's identity is its kind and
  name, declared in the frontmatter. The file name never appears in a link, so a file can be
  renamed or moved without breaking anything.
- **Link form** [proposed: agent 2026-11-20]. `@<kind>.<name>`, the same shape as `@plan.Rules`:
  `@proposal.rules`, `@convention.fixtures`. A heading or a tagged bold term is addressed by its
  slug: `@proposal.rules#two-rule-kinds`; inside the same file, `#two-rule-kinds`.
- **One file per proposal** [decided: user 2026-11-20]. A proposal and its lifecycle live in the
  same `.md` file. There is no `.proposal` file type and no separate log file.

## 3. Frontmatter: metadata only

Metadata goes in the frontmatter [decided: user 2026-11-20]; status is metadata and goes there
too [decided: user 2026-11-20]. The frontmatter holds nothing else.

```md
---
proposal rules
status merged 2026-11-20 [@plan.Rules, @task.V3.T106]
    accepted user 2026-11-20
    proposed 2026-11-19
supersedes @proposal.rules-cohesion
---
# Rules on machines
```

The shape [proposed: agent 2026-11-20]:

| Line | Meaning |
|---|---|
| `<kind> <name>` | First line, required. Kind from `config.json`; name unique within the kind |
| `status <value> [<judge>] <date> [<links>]` | The current status. Required when the kind has a status list |
| indented lines under `status` | Earlier steps, newest first, same shape. Optional; never rewritten |
| `supersedes <link>` | Optional; the document this one replaces |

- **Syntax** [proposed: agent 2026-11-20]: spec-lang, matching `.plan` and `.task` headers, not
  YAML. GitHub may show it as a raw block; locally, in the editor and in the CLI it reads cleanly.
- **Title** [proposed: agent 2026-11-20]: the H1. The frontmatter never repeats it.
- **Judge**: `user` or `agent <role>`. Omitted when nobody decided it (`proposed`, `merged`).
- **Writing**: by hand, write the new step on the `status` line and move the old one down; or
  `wk edit @proposal.rules --status merged --into @plan.Rules`, which does the same and checks
  the value.

## 4. Kinds and inline tags

### 4.1 Document kinds

Kinds are project vocabulary, declared in `wiki/config.json`, not built into the CLI and not taken
from folder names [proposed: agent 2026-11-20]:

```json
{
  "skills": ["/path/to/skills/suites/workflow"],
  "kinds": {
    "proposal":   { "status": ["draft", "proposed", "accepted", "partial", "rejected",
                               "superseded", "merged", "withdrawn"] },
    "review":     { "status": ["open", "resolved"] },
    "questions":  { "status": ["open", "answered"] },
    "revisit":    {},
    "convention": {},
    "page":       {}
  }
}
```

- A new kind is one line. `wk check` rejects an undeclared kind, a status outside the kind's list,
  a duplicate name within a kind, and a kind named like a built-in record (`plan`, `epic`, `phase`,
  `task`, `spec`, `log`).
- The lists above are the defaults the skill ships [proposed: agent 2026-11-20]. A kind with no
  list is a living document: it has no lifecycle and no `status` line.

### 4.2 Inline tags

Decisions, deferrals and questions are inline tags placed right after the bullet, heading or bold
term they are about [decided: user 2026-11-20: the tag form, as the easier one to parse].

```text
[<verb>: <judge>? <YYYY-MM-DD>(; <detail>)?]
```

```md
- **Two rule kinds** [decided: user 2026-11-20]: `invariants` and `turns`.
**A helper, not a convention** [decided: agent lead 2026-11-18]. Why: a three-step convention is
skipped under deadline. Reverse: delete `checkArgs`; document the steps in @convention.boundaries.
## Bulk starts [deferred: user 2026-10-30]. Reopen if: a real app selects many rows.
1. **Names:** `ring` or `entry`? [open: 2026-11-18; recommend A]
1. **Names:** `ring` or `entry`? [answered: user 2026-11-21; A]
```

The grammar [proposed: agent 2026-11-20]:

- **Verbs** are fixed grammar, because CLI commands act on them: `proposed`, `decided`,
  `accepted`, `rejected`, `deferred`, `reopened`, `answered`, `dropped`, `open`.
- **Judge** is `user` or `agent <role>`; `open` and `proposed` may omit it.
- **Detail** after `;` is free text or links, up to the closing `]`. For `open` it carries the
  recommendation; for `answered`, the answer.
- **Required labels** in the same paragraph: `Why:` and `Reverse:` when the judge is an agent
  [proposed: agent 2026-11-20]; `Reopen if:` on `deferred`. A user's decision needs neither.
- **What a tag is about** is the heading or bold lead term it follows; a tag with neither is an
  error (section 6.5). A tag on a heading covers the section; items under it inherit it unless they
  carry their own. Its address is that heading's or term's slug.
- **Parsing:** a tag counts only when `[` is followed by a known verb and `:`, it holds an ISO date,
  no `(` follows the `]`, and it is outside code spans and fences. Every other bracket is prose.
- **Changing a tag**: edit it in place (`open` becomes `answered`); git keeps what it was, and
  `wk show REF#slug` prints that history (section 6.5).

### 4.3 Tags in `.log` and `.task` prose

The same tags work inside `note` and `comment` prose in `.log` and `.task` files
[proposed: agent 2026-11-20]. One syntax everywhere; the entry grammar of `.log` and `.task` is
unchanged. The prose convention `Decision (user, <date>): …` that `policy-records` defines today
becomes `[decided: user <date>]`.

```text
note 2026-11-20T10:40:00Z
    Two rule kinds [decided: user 2026-11-20], from @proposal.rules#two-rule-kinds.
```

## 5. Wiki layout and git

### 5.1 File names and folders

Files sort by date for humans [decided: user 2026-11-20]. The form [proposed: agent 2026-11-20]:

- A dated document, one that records a point in time (proposal, review, questions), is named
  `YYYY-MM-DD-<slug>.md`. The slug is usually its name but need not be.
- A living document (convention, page, revisit) is undated: `conventions/fixtures.md`.
- Folders are free; the skill recommends `wiki/proposals/` and `wiki/reviews/` at the top of the
  wiki, since a proposal often spans several Plans, and `wiki/revisit.md` at the wiki root.

### 5.2 Deferrals and open questions

[proposed: agent 2026-11-20]

- A deferral or question is tagged in the document it came from. `revisit.md` (kind `revisit`)
  holds only items with no home document; the long prior art for an item sits under its heading.
- `wk list defer` and `wk list question --open` gather them from every record, so no hand-kept
  index file is needed.

### 5.3 Absorbed proposals

Today two rules disagree: the project's instructions keep superseded proposals as prior art, while
`build-a-loop` R42 deletes absorbed files. The rule [proposed: agent 2026-11-20]:

- A `merged` or `rejected` proposal is deleted, and the document or record that absorbed it names
  the last commit that holds it.
- A `superseded` proposal stays until its successor is `merged` or `rejected`, then goes with it.
- A deletion needs the authority to list it, as R42 says today.

### 5.4 Git commits

Git uses a standard format [decided: user 2026-11-20]. The format [proposed: agent 2026-11-20]:

```text
V3: merge the rules proposal into the Rules Plan

Two rule kinds and subjects land in the Plan; T106 is rewritten against them.

Refs: @proposal.rules @plan.Rules @task.V3.T106
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

- **Trailers** are git's own `Key: value` block, read with `git interpret-trailers`. One new
  trailer, `Refs:`, lists the records the commit touches.
- **Subject**: `<area>: <summary>`, as the projects write today. Conventional Commits' types
  (`feat`, `fix`) do not fit records work.
- **Areas** are a fixed list in `wiki/config.json` (`"areas": ["V3", "Proposal", "Wiki",
  "Skills"]`), checked by the commit check.
- **Commits never hold state.** Status and decisions live in the file, so they can be reviewed
  before a commit. A commit only says what it touched; views derive the timeline from it and
  nothing copies a commit into a file.

## 6. wk CLI features

[proposed: agent 2026-11-20] Wiki records extend the commands wk already has. Three things are new:
frontmatter and tag parsing, the `Refs:` commit check, and the `supersedes` relationship. Everything
else is a reference type or a flag on an existing command.

### 6.1 Gaps this closes

- **Markdown links are not indexed.** `wk refs` and `wk refs --dangling` read `.plan`, `.task`,
  `.spec` and `.log` prose only. A link inside a proposal is neither a backlink nor checked, so
  backlinks and orphans are incomplete and a broken link in a proposal goes unseen.
- **Markdown files are linked by path.** Records cite `code:wiki/conventions/fixtures.md`; moving
  the file breaks every citation. Named documents replace path links.
- **Decisions are found by convention.** `wk status` counts agent decisions by matching the prose
  lead-in `Decision (user|agent, date):` with `Why:` and `Reverse:`, in records only. Tags give it
  a strict grammar and reach into Markdown.

### 6.2 Existing commands, extended

| Command today | What it does now | With wiki records |
|---|---|---|
| `wk check` | Validates records; resolves `@`, `code:` and `skill:` links; fails on dangling | Also reads `.md` under `wiki/`: frontmatter, kinds, statuses, tags, labels, links |
| `wk refs ID` | Backlinks to a record, item, `code:` path or `skill:` | Takes `@<kind>.<name>` and `@<kind>.<name>#slug` |
| `wk refs --dangling` | Links to nothing; exit 1 if any | Covers links in `.md` and `#slug` anchors |
| `wk refs --orphans` | Items nothing links to (report only) | Covers documents; tagged items are not counted |
| `wk status` | Epics, notes, agent decisions, ready work, dangling and orphan counts | Decisions read from tags; adds open questions and accepted proposals not yet merged |
| `wk status --decisions` | Prints every agent decision | The decision listing: `--by user`, `--by agent`, `--since`, `--about` |
| `wk lint` | Advisory: line length, session residue, bare item ids, long table cells | Adds a near-miss tag and, after migration, the old `Decision (…)` lead-in |
| `wk format` | Formats records; aligns Markdown tables under `wiki/` | Normalises frontmatter spacing and tag spelling |
| `wk show REF` | Shows a record or item | Takes `@<kind>.<name>`: status steps, tags, commit timeline, backlinks |
| `wk brief @task` | Phase card, Task, one line per linked Plan or Spec item | Adds linked documents and the questions and decisions tagged about the Task |
| `wk list <type>` | Tasks, Epics, Specs | Adds any declared kind (`--status`, `--since`, `--text`), `defer` and `question` |
| `wk edit REF` | Edits fields, notes and comments | `--status` on a document; `--tag` on a heading or term |
| `wk link` / `unlink` | Typed relationships | Adds `supersedes`, written to the frontmatter |
| `wk migrate` | `spec-refs`: one-off reference migration | Adds `docs` (section 8), with `--dry-run` |
| `wk log` | Adds, shows and converts `.log` notes | Unchanged; tags in note prose are read by the same prose index |
| `wk export` / `import` | Portable JSON envelope | Carries Markdown records with their frontmatter |

- **Backlinks have one source.** The "linked from" list in `wk show` is `wk refs`, and the orphan
  count in `wk status` already covers documents nothing links to.
- **The old decision lead-in** is still read until `wk migrate docs` has run, then reported by
  `wk lint`.

### 6.3 New

| Feature | What it does |
|---|---|
| Frontmatter and tag parsing | Section 3 and section 4.2, in the prose index every command reads |
| `wk check --commit FILE` | For a commit-msg hook: the area is in the list and every `Refs:` link resolves |
| Commits in `wk show` | Reads `Refs:` trailers with `git interpret-trailers`; never writes commits into files |

### 6.4 Examples

Writing takes one line, as a commit does:

```sh
wk edit @proposal.rules#two-rule-kinds --tag decided --by user
wk edit @revisit.flow#concurrency-allow --tag deferred --by user --reopen-if "a real app needs it"
wk edit @proposal.rules --status merged --into @plan.Rules
wk link @proposal.rules @proposal.rules-cohesion --type supersedes
```

Reading:

```sh
wk list proposal --status accepted --since 2026-11-15
wk list question --open
wk list defer
wk status --decisions --by user --since 2026-11-15
wk refs @convention.fixtures
wk refs --dangling
```

`wk show` prints one timeline:

```text
$ wk show @proposal.rules
proposal rules: Rules on machines (merged)                 supersedes @proposal.rules-cohesion
2026-11-19        proposed
2026-11-20        decided  #two-rule-kinds (user)
2026-11-20        accepted (user)
2026-11-20        commit 7cce4440 Proposal: rules on machines, accepted by the user
2026-11-20        merged   into @plan.Rules @task.V3.T106
2026-11-20        commit bf2e200c V3: merge the rules proposal into the Rules Plan
linked from: @plan.Rules, @task.V3.T106, @questions.advisor
```

Every command keeps `--json`. The VS Code extension gains definition and hover for
`@<kind>.<name>` links and tags; that is a follow-on, not part of this build.

### 6.5 Items

[proposed: agent 2026-11-20] Each tagged point is an item with an address, so every command that
takes an item takes it: `wk refs`, `wk show`, `wk status --decisions --about`, `wk edit --tag`.

```md
- **Two rule kinds** [decided: user 2026-11-20]: `invariants` and `turns`.
```

The address is `@proposal.rules#two-rule-kinds`, from the bold term or heading the tag follows.

```text
$ wk show @proposal.rules#two-rule-kinds
proposal rules › Two rule kinds                 wiki/proposals/2026-11-20-rules.md:9
[decided: user 2026-11-20]  `invariants` and `turns`.
history
  2026-11-19  7a1c0e2  [proposed: agent 2026-11-19]  `invariants`, `turns` and `pairs`.
  2026-11-20  7cce444  [decided: user 2026-11-20]    `invariants` and `turns`.
linked from: @plan.Rules.D3, @task.V3.T106
```

- **One item:** `wk show REF#slug` prints the item's current tag and text, where it is, its
  history and its backlinks. The history comes from `git log -L` on the item's lines; nothing
  stores it twice.
- **Every item in a document:** `wk show @proposal.rules --items` prints one row per tagged item:
  address, verb, judge, date and first line. A `partial` proposal reads as which points were
  accepted and which rejected.
- **Across the wiki:** `wk status --decisions` and `wk list question` and `wk list defer` return
  items, each with its address.

Rules that make an item hold:

1. **A tag needs a bold lead term or a heading.** A tag on a plain bullet or paragraph has nothing
   to address; `wk check` refuses it.
2. **Slugs are unique within a file.** Two items that would share a slug are a `wk check` error
   that asks for a different term. There are no heading paths or numbers.
3. **A change is an edit in place.** `open` becomes `answered`, `proposed` becomes `decided`, on
   the same line; git keeps what it was and `wk show` prints it.
4. **A user's decision is guarded.** When the text of an item tagged `decided: user` changed in
   the working tree or the last commit and its tag's date did not, `wk lint` warns that a user
   decision was reworded without a new decision. This catches an agent narrowing the user's call.
5. **Document status stays separate.** `partial` is written by hand; `wk lint` warns only on a
   mismatch, such as every item `accepted` while the document is `proposed`.

## 7. The collaboration skill

### 7.1 What it is

`build-a-loop` says how an orchestrator runs work while the user is away. `collaboration` says how
an agent works with the user while they are present: what it does when asked for something, how
decisions are put and recorded, and which records each step of feature work leaves in `wiki/`
[proposed: agent 2026-11-20]. It is one skill with templates in `references/`; it teaches the
syntax above and cites the `wk` skill for commands. It is an entry point, beside `workflow`,
`to-epic` and `build-a-loop`.

### 7.2 Sections

1. **A request.** Sort the message: a question, an instruction, a decision, or a go. A question
   gets an answer and nothing else until the user says go. An instruction that changes the frame is
   restated in one line ("I read this as …") and waits for the user's yes.
2. **Decision rounds.** Numbered questions, each with options, complete before-and-after examples
   and a recommendation; the user replies `Q1 A`. Only what the user confirms is written down, as a
   `decided: user` tag; everything else is `proposed` or `open`.
3. **Authority.** Which calls are the agent's (small public API, implementation detail) and which
   stay the user's (scope, frame, new concepts, large API changes). Cites `policy-authority`.
4. **The proposal lifecycle.** `draft` → `proposed` → `accepted` or `partial` or `rejected` →
   `merged` into Plans, Specs and Tasks → deleted (section 5.3). A new idea is a new file; a
   revision is a new file with `supersedes`. Only tagged decisions count as decided.
5. **Document kinds and tags.** The frontmatter, the kinds, the tags and their labels, with one
   template per default kind.
6. **Deferrals and questions.** Tagged where they arise; `revisit.md` for orphans; the reopen
   trigger is required.
7. **Feature work, end to end.** Idea → proposal → reviews → decision round → merge into the Plan
   and Specs (`to-plan`, `to-spec`) → Task (`to-task`) → build, attended or by the loop → a page
   for the user → close. Each step names the record it leaves; the skill links the procedure skills
   and never repeats them.
8. **Commits.** The subject, the `Refs:` trailer and the areas.
9. **Defaults and overrides.** The skill holds general defaults and calls the person "the user". A
   project's `AGENTS.md` keeps only its overrides, as an Epic's `instructions` override
   `build-a-loop`'s rules.

### 7.3 Edits to the suite

[proposed: agent 2026-11-20]

- **`build-a-loop`**: R14 to R16 (a new instruction from the user), R31 to R34 (decisions and
  authority) and R42 (deleting absorbed files) move to `collaboration`; `build-a-loop` cites them
  and keeps only what is particular to an unattended run.
- **`policy-records`**: the decision convention becomes the tag syntax; it adds Markdown records
  and the frontmatter to what a record is, and replaces the free status line it asks exploration
  documents to start with by the frontmatter `status`.
- **`interview`**: cites `collaboration` for the round format; its output (the Plan as ADR) is
  unchanged.
- **`wk`** and its `syntax.md`: Markdown records, frontmatter, tags, kinds in `config.json`,
  `Refs:`, and the new commands.
- **`workflow`** (the router): lists `collaboration` as the entry point for attended work.
- **`DESIGN.md`** and the suite's `AGENTS.md`: `collaboration` joins the entry points, with
  `allow_implicit_invocation: true`.

## 8. Rollout

[proposed: agent 2026-11-20]

1. The user approves this proposal; its tags become `decided: user`.
2. Build the skill and the suite edits; validate with `scripts/validate-suite.py`.
3. On the user's go, build the spec-lang and wk features, test first.
4. Convert existing records with `wk migrate docs` in one pass: rename dated files, write
   frontmatter from title parentheticals and `**Status (…):**` lines, rewrite `(the user, <date>)`
   markers as tags, rewrite `code:wiki/….md` path links in every record as `@<kind>.<name>`,
   and report every line it could not convert. First target: the 37 files in
   Flow State's `wiki/plans/flow/references/proposals/`, its `revisit.md` and `open-items.md`, and
   its `wiki/conventions/`.

## 9. Considered and dropped

- **A separate log per document, or typed log entries** (`status`, `decision`, `defer` as `.log`
  entry kinds): splits a document from its lifecycle. Dropped for inline tags.
- **`log` fences inside Markdown**: hard to read in the middle of prose. Dropped for tags.
- **A `.proposal` file type**: more than a proposal needs. Dropped for `.md` with frontmatter.
- **`@doc.<name>`, or names from file names with dates**: untidy and hides the kind. Dropped for
  `@<kind>.<name>`.
- **A Status line in the body**: status is metadata. Dropped for the frontmatter.
- **Parenthetical markers** `(decided by the user, 2026-11-20)`: harder to tell from prose. Dropped
  for tags.
- **Status set by commit trailers**: puts one fact in two places. Commits only link.
- **Footnotes for an agent's reasons**: moves the reasons away from the decision.
- **Kinds from folder names, or built into the CLI**: breaks on a move, or needs a release for a new
  kind.

## 10. Risks

- **GitHub rendering**: spec-lang frontmatter is not YAML, so GitHub may show it raw.
- **Tag false positives**: prose that happens to read `[open: 2026-…]` becomes a tag. The strict
  verb, colon and date rule makes this rare; `wk check` reports every tag it parsed.
- **Slug drift**: renaming a heading breaks `#slug` links to it. `wk check` reports the dangling
  link, as it does for anchors today.
