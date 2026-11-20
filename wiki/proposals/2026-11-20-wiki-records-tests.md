# Wiki records: test cases

**Bottom line:** every case below is a test written before the code, through the public CLI
(`runWorkflowCli`), against a temporary repository. Each cites the section of
`2026-11-20-wiki-records.md` (§) it checks. Expected results come from the proposal and this file,
never from running code. Calls marked **[agent]** are the lead agent's implementation decisions,
made where the proposal left a detail open.

## Shared fixture

A temp repository with `wiki/config.json`, one Plan `@plan.Road` (outcome `O1`), one Epic `Road`
(active) with phase `P1` and Task `T1`, and the Markdown files each case adds. Git cases run
`git init`, set a local user, and commit with fixed dates (`GIT_AUTHOR_DATE`,
`GIT_COMMITTER_DATE`). Dates in examples are fixed strings; the clock is never read except where a
case says "today".

**Default kinds [agent]:** when `wiki/config.json` has no `kinds`, the kinds are `proposal`,
`review`, `questions`, `revisit`, `convention`, `page`, with the status lists of policy-records.
When `kinds` is present, exactly those kinds exist.

**Names [agent]:** a name matches `[A-Za-z][A-Za-z0-9-]*`. **Slugs [agent]:** an item's slug is
made by the same function as `skill:NAME#heading-slug` heading anchors, from the heading text or
the bold lead term, with the tag removed.

**JSON [agent]:** every new listing has `--json`, shaped like existing results:
`{ ok, command, root, valid, configDiagnostics, ... }` plus exactly one payload key:

| Command | Payload key | Shape |
|---|---|---|
| `show @<kind>.<name>` | `record` | `{ kind, name, title, filePath, status, history, supersedes?, items, backlinks, commits }` |
| `show @<kind>.<name>#<slug>` | `item` | an item, plus `history` and `backlinks` |
| `list <kind>` | `records` | `[{ kind, name, title, filePath, status }]` |
| `list defer`, `list question` | `items` | `[item]` |

- **status / history step:** `{ value, judge?, date, links }`; `judge` is absent when omitted.
- **item:** `{ address, slug, verb, judge?, date, detail?, text, filePath, line }`. `address` is
  `@<kind>.<name>#<slug>` in a Markdown record, and `<filePath>@<timestamp>` for a note or comment.
- **backlink:** the existing `refs` link shape `{ filePath, line, via, target, written }`.
- **commit:** `{ hash, date, subject }`, `hash` the 7-character short hash.
- `status --json` adds `openQuestions: [item]` and `acceptedNotMerged: [{ kind, name, filePath,
  status }]`; `agentDecisions` entries gain `address`, `verb`, `judge`.

## A. Frontmatter and kinds (§2, §3, §4.1)

1. A `.md` file starting `---` / `proposal rules` / `status proposed 2026-11-19` / `---` checks
   clean; `wk show @proposal.rules --json` has `kind: "proposal"`, `name: "rules"`,
   `status: { value: "proposed", date: "2026-11-19" }`, `title` from the H1.
2. Status with history: `status merged 2026-11-20 [@plan.Road]` then indented `accepted user
   2026-11-20` and `proposed 2026-11-19`: `status.value` is `merged`, `status.links` is
   `["@plan.Road"]`, `history` lists the two earlier steps newest first, with `judge: "user"` on
   the accepted step.
3. Undeclared kind `memo rules` → check fails, `MARKDOWN_KIND_UNDECLARED`.
4. A config `kinds` without `proposal` makes `proposal rules` fail the same way; a config kind
   `decision-log: {}` is accepted.
5. Kind named `plan`, `epic`, `phase`, `task`, `spec` or `log` in config → `WORKFLOW_CONFIG`.
6. Status value not in the kind's list (`status shipped 2026-11-20`) → `MARKDOWN_STATUS_VALUE`;
   the same for a history step.
7. A kind with a status list and no `status` line → `MARKDOWN_STATUS_MISSING`.
8. A living kind (`convention fixtures`) with a `status` line → `MARKDOWN_STATUS_UNEXPECTED`.
9. History out of order (a step dated after the line above it) → `MARKDOWN_STATUS_ORDER`.
10. Invalid date (`2026-13-40`) in status → `MARKDOWN_STATUS_VALUE`.
11. Two files declaring `proposal rules` → `MARKDOWN_NAME_DUPLICATE`, naming both files; the
    same name under two kinds (`proposal rules`, `review rules`) is fine.
12. Invalid name (`proposal 9rules`) → `MARKDOWN_NAME_INVALID`.
13. Unknown frontmatter line (`owner arpit`) or a missing closing `---` → `MARKDOWN_FRONTMATTER`.
14. `supersedes @proposal.old` resolves when `proposal old` exists; dangling →
    `UNRESOLVED_PROSE_REFERENCE`.
15. A `.md` with no frontmatter is valid and has no name; its links are still checked (C1).
16. The file name never matters: `wiki/x/2026-11-20-anything.md` declaring `proposal rules` is
    `@proposal.rules`; moving the file keeps every link valid.
17. Markdown outside `wiki/` is never read.

## B. Tags (§4.2, §4.3, §6.5)

1. `- **Two rule kinds** [decided: user 2026-11-20]: text` parses; `wk show @proposal.rules
   --items --json` has an item `{ slug: "two-rule-kinds", verb: "decided", judge: "user",
   date: "2026-11-20", line }`.
2. Every verb parses: `proposed`, `decided`, `accepted`, `rejected`, `deferred`, `reopened`,
   `answered`, `dropped`, `open`.
3. Judge forms: `user`, `agent builder`, `agent lead`; omitted only for `open` and `proposed`;
   `[decided: 2026-11-20]` → `TAG_JUDGE`.
4. Detail: `[open: 2026-11-18; recommend A]` has `detail: "recommend A"`;
   `[answered: user 2026-11-21; A]` has `detail: "A"`; links in detail resolve.
5. Agent decision without `Why:` or `Reverse:` in its paragraph → `TAG_LABEL_MISSING`; with both
   it is clean. A user decision needs neither.
6. `deferred` without `Reopen if:` → `TAG_LABEL_MISSING`.
7. Tag on a plain bullet with no bold lead term and not on a heading → `TAG_NO_ITEM`.
8. Tag on a heading: the heading's slug is the item; bullets under it without their own tag
   inherit it (`--items` lists the heading item once; `wk status --decisions --json` lists it
   once).
9. Two items with the same slug in one file → `ITEM_SLUG_DUPLICATE`.
10. Not tags: a bracket followed by `(` (a Markdown link `[decided: x](y)`), an unknown verb
    (`[shipped: user 2026-11-20]`), a tag inside a code span or fence, a bracket with no ISO date.
    None is parsed or reported by check.
11. Bad date inside an otherwise valid tag (`[decided: user 2026-02-30]`) → `TAG_DATE`.
12. In a `.log` note and a `.task` comment, `[decided: agent builder 2026-11-09] Retry GET only.
    Why: … Reverse: …` parses with the note as the item (no lead term needed); the item's address
    is the note's file and timestamp.
13. `@proposal.rules#two-rule-kinds` resolves from another record; `#two-rule-kinds` resolves in
    the same file; `@proposal.rules#missing` → `UNRESOLVED_PROSE_REFERENCE`.

## C. Links, refs, dangling, orphans (§2, §6.1, §6.2)

1. `@task.Road.T1` written in a `.md` under `wiki/` appears in `wk refs @task.Road.T1` with that
   file and line, `via: "prose"`.
2. A dangling `@task.Road.T9` in a `.md` makes `wk check` fail and appears in
   `wk refs --dangling`.
3. `code:` and `skill:` links in `.md` resolve and dangle exactly as in `.task` prose.
4. Links in code spans and fences of a `.md` are ignored.
5. `wk refs @proposal.rules` lists links to the document; `wk refs @proposal.rules#slug` lists
   links to that item only.
6. `wk refs --orphans` lists a named document nothing links to (`@proposal.lonely`), and never
   lists items (tagged bullets) or unnamed `.md` files.
7. An existing `code:wiki/conventions/fixtures.md` path link still resolves.
8. A `.md` linking a Plan item (`@plan.Road.O1`) removes that item from `--orphans`.

## D. Views (§6.2, §6.5)

1. `wk status --json` counts agent decisions from `decided: agent` tags in `.md`, `.log` and
   `.task`, plus the older `Decision (agent, <date>):` lead-in; both appear in `agentDecisions`.
2. `wk status --json` has `openQuestions` (every `open` tag, with address and detail) and
   `acceptedNotMerged` (proposals whose current status is `accepted` or `partial`).
3. `wk status --decisions --by user` lists only user decisions; `--by agent` only agent ones;
   `--since 2026-11-15` drops older ones; `--about @task.Road.T1` keeps decisions whose paragraph
   links that Task.
4. `wk show @proposal.rules` (text) prints the kind, name, title, current status, the status
   steps, and `linked from:` with every backlink; `--json` has `history`, `items`, `backlinks`.
5. `wk show @proposal.rules --items` prints one row per tagged item: address, verb, judge, date,
   first line of text.
6. `wk show @proposal.rules#two-rule-kinds` prints the item's tag, text, file:line and backlinks.
7. `wk list proposal --json` lists every proposal with name, file, status; `--status accepted`
   filters by current status; `--since 2026-11-15` by current status date; `--text rule` by name
   or title.
8. `wk list defer` lists every item whose current verb is `deferred`, with its `Reopen if:` text;
   a `reopened` or `dropped` item is not listed.
9. `wk list question --open` lists every `open` tag with its detail; an `answered` one is not.
10. `wk list memo` (undeclared kind) is an error, exit 1.
11. `wk brief @task.Road.T1` includes a line for each `.md` record that links the Task, and the
    decisions and open questions whose paragraph links it.
12. `wk show @proposal.missing` → exit 1, `QUERY_NOT_FOUND`.

## E. Writing (§3, §6.2, §6.4)

1. `wk edit @proposal.rules --status accepted --by user`, with current `proposed 2026-11-19`,
   writes `status accepted user <today>` and moves `proposed 2026-11-19` to the first history
   line; the rest of the file is byte-identical.
2. `--status merged --into @plan.Road` writes `[@plan.Road]` on the status line.
3. `--status shipped` → refused, `MARKDOWN_STATUS_VALUE`, file unchanged.
4. `wk edit @proposal.rules#two-rule-kinds --tag decided --by user` inserts
   `[decided: user <today>]` right after the bold lead term; when the item already has a tag, it
   replaces it in place.
5. `--tag deferred --by user --reopen-if "a real app needs it"` writes the tag and the
   `Reopen if:` label; without `--reopen-if` → refused, `TAG_LABEL_MISSING`.
6. `--tag decided --by "agent builder" --why "…" --reverse "…"` writes both labels; missing either
   → refused.
7. `--tag open --recommend A` writes `[open: <today>; recommend A]`.
8. `wk link @proposal.new @proposal.old --type supersedes` writes `supersedes @proposal.old` into
   the new file's frontmatter; `wk unlink` with the same arguments removes it; a target that is
   not a Markdown record → refused.
9. Writing to a kind with no status list (`--status` on a convention) → refused,
   `MARKDOWN_STATUS_UNEXPECTED`.

## F. Lint and format (§6.2)

1. `wk lint` reports `TAG_NEAR_MISS` for `[decided user 2026-11-20]` and
   `[decided: user 20-11-2026]`, and nothing for a valid tag.
2. `wk lint` reports `DECISION_LEAD_IN` for a `Decision (agent, 2026-11-09):` paragraph.
3. `wk lint` reports `STATUS_ITEMS_MISMATCH` when every tagged item is `accepted` or `decided`
   and the document status is `proposed`.
4. `wk format --write` turns `proposal   rules`, a 2-space history indent and
   `[ decided:user  2026-11-20 ]` into canonical spacing (`proposal rules`, 4 spaces,
   `[decided: user 2026-11-20]`); a second run changes nothing; `--check` reports the first diff.

## G. Git (§5.4, §6.3, §6.5)

1. `wk show @proposal.rules` lists commits whose `Refs:` trailer names `@proposal.rules`, by
   short hash, date and subject, merged into the status steps by date; a commit whose trailer
   names another record is not listed.
2. `wk show @proposal.rules#two-rule-kinds` prints a `history` of the item's line across commits
   (from `git log -L`), oldest first, each with hash, date and the tag at that commit.
3. `wk lint` reports `USER_DECISION_REWORDED` when an item tagged `decided: user` has different
   text in the working tree than at HEAD while its tag date is unchanged; also when the change is
   in the last commit (HEAD versus HEAD~1); a change with a new tag date is not reported.
4. `wk check --commit FILE` passes `V3: x` with `Refs: @task.Road.T1` when `areas` lists `V3`;
   fails with `COMMIT_AREA` for an unlisted area; fails with `UNRESOLVED_PROSE_REFERENCE` for a
   dangling `Refs:` link; without an `areas` list any area passes; a message with no `Refs:`
   passes.
5. Outside a git repository, `wk show` prints no commits and no history, with a warning, exit 0.

## H. Migration (§8)

1. `wk migrate docs --kind proposal --dry-run PATH` prints the planned changes and writes
   nothing.
2. Without `--dry-run`, `rules-2026-11-20.md` becomes `2026-11-20-rules.md` with frontmatter
   `proposal rules`; a title parenthetical `(proposed, 2026-11-19)` becomes
   `status proposed 2026-11-19` and leaves the H1 as `# Rules on machines`.
3. `- **Two rule kinds** (the user, 2026-11-20): x` becomes
   `- **Two rule kinds** [decided: user 2026-11-20]: x`.
4. A `Decision (agent, 2026-11-09): x` lead-in in a `.log` note becomes
   `[decided: agent 2026-11-09] x`, keeping `Why:` and `Reverse:`.
5. `code:wiki/.../rules-2026-11-20.md` links in `.task` and `.log` files become `@proposal.rules`.
6. Lines it cannot convert (a `**Status (2026-11-20):** acted on: …` line) are listed in the
   report with file and line and left unchanged; after migration `wk check` passes.

## I. Export and import (§6.2)

1. `wk export` includes Markdown records with their path and full text; `wk import` of that
   envelope into an empty repository recreates them byte-identically.

## Out of scope

The VS Code extension, performance budgets, and fuzzing are not in this round.

## Review round 1: decisions and added cases

The test review found loose assertions, one fixture bug and gaps from real data (the copy of a real
wiki in `.trial/flow-state/wiki`). Every call below is the lead agent's **[agent]** decision; three
amend the proposal and are listed for the user (marked **amends §**).

### Calls

1. **Fixture:** the shared base files are canonical (`wk format --check` passes on the bare
   fixture). `field()` and `rows()` are removed; tests read the pinned payload keys.
2. **Clock:** tests pass `now` to `runWorkflowCli` (it accepts `now?: () => Date`); "today" is
   that date.
3. **`links`** is always present on a status step, `[]` when empty.
4. **`status --decisions`** lists agent decisions by default, as today; `--by user` and
   `--by all` widen it. `--since D` includes decisions dated D. Its `--json` payload key is
   `decisions` (items with `address`, `verb`, `judge`); plain `status --json` keeps
   `agentDecisions`.
5. **Errors:** `show` and `list` of an unknown record or kind exit 1 with
   `error.code: "QUERY_NOT_FOUND"` in `--json`; existing `show @task…` errors are unchanged.
   A `link`/`unlink --type supersedes` target that is not a Markdown record is refused with
   `EDIT_TARGET_NOT_FOUND`.
6. **Same-file item links are `@#slug`** (**amends §2**). A bare `#word` (`#fff`, `#123`) is prose,
   never a link. `@#missing` → `UNRESOLVED_PROSE_REFERENCE`.
7. **Judge** is `user`, or `agent` followed by an optional role of one or more words, ending at the
   date: `agent`, `agent builder`, `agent the orchestrator`.
8. **Tag position:** a tag anywhere on the first line of an item counts. The item is that line's
   bold lead term (slug from its text without a trailing colon) or its heading.
9. **An item's paragraph** (where labels and links count) runs from the tag's line through its
   list item, including continuation lines, nested sub-bullets and indented fences, and ends at the
   next sibling item or a blank line outside the list. A heading tag's paragraph is the heading
   line and the first paragraph under it. A `Why:` in another item's paragraph does not count.
10. **Heading inheritance** stops at the next heading of the same or a higher level.
11. **Fences** follow CommonMark: indented fences, `~~~`, and fences longer than three backticks.
12. **One tag per note or comment** (**amends §4.3**): a second tag in the same note →
    `TAG_MULTIPLE_IN_NOTE`.
13. **`supersedes`** is written after the last `status` history line, or after the kind line when
    there is no `status` line.
14. **Item history follows renames** (`git log -L` with rename detection), and a multi-line item's
    history covers all its lines.
15. **Rewording guard** compares item text with whitespace collapsed, so rewrapping is not
    rewording.
16. **Commit check:** `#` comment lines are ignored; subjects starting `Merge `, `Revert ` or
    `fixup!` skip the area check; a subject with no `<area>:` → `COMMIT_AREA` when `areas` is set;
    `Refs:` counts only in the final trailer paragraph; `@proposal.x#slug` is a valid `Refs:` link;
    `--root` may be a subdirectory of the git top level.
17. **Config:** `kinds` that is not an object of objects, or `areas` that is not an array of
    strings → `WORKFLOW_CONFIG`.
18. **Migration is best effort and never leaves `wk check` failing:** what it cannot convert to a
    valid result it reports with file and line and leaves unchanged. It is idempotent, skips files
    that already have frontmatter, takes the kind per run (`--kind KIND PATH...`, files or
    folders), and reports a name that would duplicate one instead of writing it.
19. **Migration of statuses** (**amends §8 and H6**): a title parenthetical gives the first status
    (`(proposed, D)`, `(D, proposed)`, `(accepted, D)`; `(proposed)` takes the file's date); a title
    with no status gives `status proposed <file date>`; other parentheticals stay in the H1. A
    `**Status (D):** acted on:` line converts when it reads "superseded by <name>" (`superseded D`,
    and the successor gets `supersedes`), or "adopted as / folded into / merged as / decided by"
    with links (`merged D [links]`); the converted line is removed. Any other Status line is
    reported and kept. Living kinds (`convention`, `page`, `revisit`) never get a `status`.
20. **Migration of decisions:** `(the user, D)`, `(user, D)`, `(agent, D)`, `(agent: <role>, D)` and
    `(orchestrator, delegated by the user, D)` convert, with anything after the date going to the
    tag detail (`Q4 A`); an agent decision without both `Why:` and `Reverse:`, a deferral without
    `Reopen if:`, an undated or unparseable marker, a marker on a plain bullet with no bold term,
    and a note with several decisions are reported, not converted. Prose that merely mentions
    "Decision (agent)" mid-sentence is not touched.
21. **Migration of links:** `code:wiki/….md` links in `.task`, `.log`, `.plan` and `.md` files,
    including before trailing punctuation, become `@<kind>.<name>`; relative Markdown links to a
    renamed file get the new path; links to missing files are reported.
22. **No H1:** a record without one has no `title` in JSON; nothing crashes.

### Added cases

- **A18** a config with `"areas": "V3"` or `"kinds": []` → `WORKFLOW_CONFIG`.
- **A19** a `.md` whose first line is `---` with prose and a closing `---` → `MARKDOWN_FRONTMATTER`.
- **A20** `wiki/x.md` with a dangling link fails check while `docs/memo.md` and `README.md` with
  dangling links are ignored by `check`, `refs`, `status` and `export` (positive control for A17).
- **A21** `proposal boundaries` and `convention boundaries` coexist.
- **A22** a record with no H1: `show --json` has no `title`.
- **B14** `[decided: agent 2026-11-09]` has `judge: "agent"` and still needs `Why:`/`Reverse:`;
  `[decided: agent the orchestrator 2026-11-09]` has `judge: "agent the orchestrator"`.
- **B15** labels on a continuation line and in a nested sub-bullet count; a `Why:` in the next
  item's paragraph does not (`TAG_LABEL_MISSING`).
- **B16** `1. **Names:** \`ring\` or \`entry\`? [open: 2026-11-18; recommend A]` parses, slug `names`.
- **B17** a tag inside an indented fence, a `~~~` fence, a 4-backtick fence, or a heading's code
  span is not parsed.
- **B18** heading inheritance stops at the next same-level heading and covers deeper sub-headings.
- **B19** two tags in one `.log` note → `TAG_MULTIPLE_IN_NOTE`.
- **B20** slug table: `**\`concurrency: "allow"\`**`, `**Streams' fallback to trimmed v2**`,
  `### 9.1 Props: the settled model`, `### 2.1 Decisions` give the same slugs as `skill:` heading
  anchors.
- **B21** `@#missing` in the same file → `UNRESOLVED_PROSE_REFERENCE`; `#fff`, `#123` and
  `# Heading` in prose are not links.
- **B22** `[k: string]`, `[open high]`, `[proposed, 2026-11-19]` in prose are neither tags nor
  `TAG_NEAR_MISS`.
- **D13** `status --decisions --by all` lists user and agent decisions; the default lists agent
  ones only.
- **E10** `--status` on a record with a two-step history: the new step goes on top and the old
  lines stay byte-identical, including a moved step's judge and links.
- **E11** `--tag` on a heading item, and replacing a tag that has a `; detail`.
- **E12** `link --type supersedes` on a file with history lines, and on a living kind with no
  `status` line.
- **F5** `format --write` leaves tag-like text in code spans and fences, tables, and a file with no
  frontmatter or tags byte-identical.
- **G6** item history across a file rename, and of a two-line item.
- **G7** rewrapping a user decision's text (whitespace only) is not `USER_DECISION_REWORDED`;
  changing a word in its second line is.
- **G8** commit-msg file with `#` comment lines passes; `Merge …` skips the area; a subject with no
  area fails `COMMIT_AREA`; a `Refs:` line in the body, not the trailer block, is ignored.
- **G9** `--root` set to a subdirectory of the git top level still finds commits and history.
- **H7** title spellings: each row of call 19, plus `(2026-11-17, proposed, ideas only)` (status
  `proposed`, the rest kept in the H1) and a page title `(T58, 2026-11-20)` (unchanged, no status).
- **H8** title `(proposed, 2026-11-19)` plus `**Status (2026-11-20):** acted on: adopted as
  @task.Road.T1` → `status merged 2026-11-20 [@task.Road.T1]` over `proposed 2026-11-19`, Status
  line removed.
- **H9** "superseded by rules-revised" → old file `superseded`, successor `supersedes @proposal.<old>`.
- **H10** a convention with a body `Status:` line gets no frontmatter `status`; the line stays.
- **H11** decision spellings table from call 20, each converted or reported as stated.
- **H12** relative Markdown links to a renamed file are rewritten; a link to a missing file is
  reported.
- **H13** a second run changes nothing; a file with frontmatter is skipped; `README.md` in two
  folders reports the duplicate name and writes neither.
- **H14** `test-strategy-2026-11-18-r2.md` (date mid-name) is reported, not renamed.
- **H15** after migrating a small copy of real shapes, `wk check` passes.
- **I2** export and import keep a CRLF file, a file without a final newline, and a file with a `---`
  thematic break in the body byte-identical.

### Tightened assertions

H1 asserts the dry run lists frontmatter and tag rewrites; H2 and H3 compare whole files; H4 runs
`check` after; H5 adds `.plan` and `.md` sources; A3 to A13 assert exit 1 and the code, A11 also
`filePath` and `line`; B8 and D3 use `--json` and compare addresses exactly; B12 asserts note
addresses; C5 pins that a document's refs include links to its items; D1, D2 assert `address`,
`verb`, `judge` and deep-equal `acceptedNotMerged`; D4, D7 deep-equal `backlinks` and `records`;
D10, D12 assert `error.code`; G1 interleaves a status step between two commits and checks
`record.commits`.

## Trial round: fixes from the real-wiki run

A run on a copy of a real wiki (76 Markdown files, 37 proposals) found the bugs below. Each fix
ships with a test named `T<n>` that fails before the fix. Every call is **[agent]**.

1. **Labels go at the end of the item's paragraph,** on a new line indented like its continuation
   lines, never spliced into a wrapped line. An existing label is replaced with the new value;
   retagging away from `deferred` removes `Reopen if:`; away from an agent `decided`, removes
   `Why:` and `Reverse:`.
2. **A user's decision is changed only by the user:** `edit --tag` on an item tagged
   `decided: user` with a non-user `--by` → refused, `EDIT_USER_DECISION`, file unchanged.
3. **Human output never escapes text:** `show` and `list` print real line breaks.
4. **`supersedes`:** a record cannot supersede itself (`EDIT_SELF_LINK`) or a record of another
   kind (`EDIT_KIND_MISMATCH`); a missing target is `EDIT_TARGET_NOT_FOUND`; a record already
   superseding another names it in the refusal ("unlink @proposal.x first").
5. **Slugs keep Unicode letters and digits** (`**Ünï cödé**` → `ünï-cödé`), in the one slug
   function shared with `skill:` heading anchors.
6. **Same-day status steps print oldest first:** among steps with one date, the lower frontmatter
   line is older.
7. **Rewording guard compares against the commit that set the tag:** the item's text now versus
   its text in the oldest commit of its history that carries the same tag, whitespace collapsed.
   A reword stays flagged after later unrelated commits.
8. **Migration reads more acted-on sentences:** `decided in @x`, `merged as @x`, `built by @x`,
   `applied for … @x`, `adopted as … (code:… or @x)` give `merged D [links]`; `superseded by <old
   file stem>` resolves the stem to the record's new name; `accepted as <words> (the user, D2)`
   adds `accepted user D2`. A report quotes the sentence it could not read.
9. **`wk lint` reports `STATUS_IN_BODY`** for a `**Status (…):**` line left in a record body.
10. **Migration markers:** `(the user, D, Q16 B; built by …)` converts with detail `Q16 B; built by
    …`; a bold block marker `**Decided (the user, D):**` is reported, never skipped silently; the
    report wording for a bad date names the text it could not read as a date.
11. **Migration formats the files it changed,** and only those, so `format --check` finds no new
    diffs after it.
12. **Item text:** a heading item's text is its heading line and first paragraph, not the whole
    section. Human `list question` prints each item's detail (recommendation or answer).
13. **`--tag answered` requires `--answer`** (refused otherwise, `TAG_LABEL_MISSING`).
14. **Tags outside items:** a tag in a table row → `TAG_NO_ITEM`; a second tag on one item's line →
    `TAG_MULTIPLE_ON_ITEM`.
15. **Small fixes:** `list <kind> --status X` with X not in the kind's list → exit 1,
    `MARKDOWN_STATUS_VALUE`; `list question --text` filters; `status --help` describes tags;
    `check --commit` on a missing file → exit 1 with a one-line message; `edit --by robot` →
    `TAG_JUDGE`, not a usage dump; an empty commit message → `COMMIT_EMPTY`; `brief` prints each
    document's status; migration reports plain-text mentions of a renamed file's old path.

Left as designed: a tag may sit anywhere on an item's first line (Call 8), so a long bold term
gives a long slug; frontmatter with extra spaces is valid and `format` normalises it.

## Stress round: fixes from the lead's own break tests

Scale held (3,000 records with 60,000 items: `check` 0.56 s), concurrent edits on one file all
landed, CRLF survived edits, git ran no shell for odd names or injection-shaped messages. These
broke; each fix ships with a test `T<n>`. Every call is **[agent]**.

16. **Linear tag scanning:** a line of 200,000 unclosed `[open: ` brackets hung `check` and
    `lint` (quadratic: the tag and near-miss patterns rescan to the end of the line from every
    `[`). A tag's body cannot contain `[`, so both patterns stop at the next `[`. Test: 100,000
    unclosed brackets on one line, `check` and `lint` finish within 5 s.
17. **A leading byte-order mark** no longer hides the frontmatter: it is ignored when reading and
    kept when writing.
18. **`check` judges `supersedes`** as `link` does: itself → `MARKDOWN_SUPERSEDES_SELF`; a record of
    another kind → `MARKDOWN_SUPERSEDES_KIND`.
19. **HTML comments are not prose:** tags and links inside `<!-- … -->`, on one line or several,
    are ignored, as in code spans.
20. **Tag detail from the CLI:** `--answer` or `--recommend` holding `[`, `]` or a line break →
    refused with `TAG_DETAIL_INVALID`, file unchanged.
21. **Migration wording:** a file named `-2026-11-20.md` (nothing before the date) is reported as
    having no name, not as having a date in the middle.

## Output budget: calls for agent context

Measured on the real wiki copy: `lint` prints 199 KB, `status --json` 36 KB, `status --decisions
--by all` 29 KB, `refs --orphans` 16 KB; on 3,000 generated records `status --decisions` prints
2.3 MB and `list defer` 2.4 MB. Agents call these repeatedly, so text output gets a budget.
Every call is **[agent]**; each ships with a test `T<n>`.

22. **Text lists stop at 50 rows by default:** `check` diagnostics, `lint` findings, `refs` (links,
    `--dangling`, `--orphans`), `list`, `status --decisions` and `show --items` print at most 50
    rows, then one line `… and N more (--limit N or --all)`. `--limit N` and `--all` change it.
    Exit codes and counts always reflect the whole result.
23. **JSON is complete unless asked:** `--json` output keeps every row unless `--limit N` is given,
    and then carries `total` beside the cut list. Existing JSON contracts are unchanged.
24. **`status --decisions` prints one line per decision:** address, judge, date and the first line
    of its text cut to 100 characters; `wk show <address>` prints the whole item.
25. **A `-->` with no open comment is prose:** the comment state is tracked across lines, so text
    before a `-->` is hidden only when a `<!--` on an earlier line or earlier on the same line is
    still open. `A --> B` with a link before the arrow keeps the link.

## Speed round

Four experimenters measured ideas on scratch copies; the accepted ones are applied with output
byte-identical. Real wiki: `check` 339 → 262 ms, `status` 456 → 278 ms; 3,000 records: `check`
673 → 511 ms; `lint` on a git history of 51 commits spawned 1,151 git processes, now 3.

- **Bundle minify** [rejected: agent lead 2026-11-20]. Why: about 4 ms per command for mangled
  stack traces. Reverse: add `minify: true` to the pack entry in vite.config.ts.
- **Lazy Langium grammar** [deferred: agent lead 2026-11-20]. About 6 ms per command for a second
  bundle and packaging change. Reopen if: startup becomes a measured cost for agents.

## VS Code extension: cases

The extension (`vscode/`, `src/vscode/`) knows only `.spec`, `.plan`, `.task` and `.log`, and only
the built-in link kinds. These cases bring it to the same records the CLI reads. Each is a test
`V<n>` written before the change, at the extension's existing test boundary (the node tests
`src/test/vscode-*.test.ts` and the TextMate test). Every call is **[agent]**.

1. **Scope:** Markdown under the records folder is served (`**/wiki/**/*.md`); Markdown elsewhere
   is not. Markdown stays VS Code's own language; the extension adds providers for those files.
2. **Diagnostics in `.md`:** the findings `wk check` reports for a Markdown record (dangling links,
   tag and frontmatter codes) appear with the same code, line and message, refreshed through the
   existing coalesced analysis, not a full recheck per keystroke. A `.md` outside `wiki/` gets none.
3. **Definition:** `@proposal.rules` from a `.task`, `.plan`, `.log` or `.md` goes to the record's
   frontmatter kind line; `@proposal.rules#two-rule-kinds` and `@#two-rule-kinds` go to the item's
   line; an undeclared kind or missing name gives no definition.
4. **Hover:** on a record link, its kind, name, title and current status (value, judge, date); on an
   item link, its tag and first line of text; nothing on an unresolved link.
5. **References:** find-references on a record or item lists the same links as `wk refs`.
6. **Highlighting:** an injection grammar into Markdown and the record grammars scopes a tag's
   brackets, verb, judge, date and detail distinctly; text in code spans and fences is untouched.
   Generated grammar files stay in sync with `nub run vscode:grammar`.
7. **Release:** the extension version goes from 0.3.1 to 0.4.0, and its README gains a short
   section on Markdown records.
