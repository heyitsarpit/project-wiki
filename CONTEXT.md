# Specification Workflow

This glossary defines the records and relationships used by the repository's human-authored specification and work graph.

## Records and references

**Artifact**:
A project record represented as a plan, task, or specification file.

**Logical ID**:
A stable name for a record or addressable object that does not depend on its file path.

**Local reference**:
A reference to an object in the same source file, written as @<logical-id>, such as @T1, @D2, or @R1.

**Cross-file reference**:
A reference to an object in another file, written using its existing qualified object notation, such as @plan.RebuildWorkflow.O1 or @task.RebuildWorkflow.T1A.

**Prose reference**:
A local or cross-file reference written inside prose (a description, comment, note, loop section or Spec text) rather than in a relationship field. It is checked like any other link but adds no relationship edge. Any object may link any object in prose; no limit applies by artifact kind.

**Link**:
A reference to an object, a file or a skill, stored once where it is written: in a relationship field or in prose. Backlinks are derived, never stored. A link that resolves to nothing is dangling; an object nothing links to is an orphan.

**Code link**:
`code:PATH`, `code:PATH:LINE` or `code:PATH#TEXT`, a link to a repository file, a line of it, or text in it. `code:PATH?` names a file not yet written: the path is checked to be inside the repository, not to exist.

**Skill link**:
`skill:NAME` or `skill:NAME#heading-slug`, a link to an installed skill, found through the ordered `skills` array of library roots in `wiki/config.json`. It began as a writing convention (the user, 2026-11-09) and became a checked link with the wiki proposal's L4.

**Decision (prose)**:
A paragraph led by `Decision (user|agent, date):`, followed by `Why:` and `Reverse:`. The older form of a `decided` tag: a writing convention, never checked, still read; `wk status` counts the ones agents made and `--decisions` prints each at the line of its lead. Nothing tracks whether the user has read one.

**Markdown record**:
A `.md` file under the records folder. Every Markdown file is read for links, code spans, fences and HTML comments excepted; one that starts with frontmatter is a record with a kind, a name and, for most kinds, a status. Proposals, reviews, question lists, conventions and pages are Markdown records. The frontmatter is project-wiki syntax, not YAML: `<kind> <name>`, then `status <value> [<judge>] <date> [<links>]` with earlier steps indented under it, newest first, then `supersedes <link>`. The title is the first H1. A file with no frontmatter has no identity, so nothing can link to it by name.

**Kind**:
The class of a Markdown record, declared in `wiki/config.json` under `kinds` with an optional `status` list (`proposal`, `review`, `questions`, `revisit`, `convention`, `page` when the config declares none). A kind with no list is a living document and takes no `status` line. A kind is never named like a built-in record (`plan`, `epic`, `phase`, `task`, `spec`, `log`).

**Document link (`@<kind>.<name>`)**:
A link to a Markdown record by kind and name, never by file path, so a file can move freely: `@proposal.rules`. `@<kind>.<name>#<slug>` links one of its items, and `@#<slug>` an item of the file it is written in. A `@<kind>.<name>` token is a link only when the kind is declared; other `@words` stay prose.

**Tag**:
An inline `[<verb>: <judge>? <YYYY-MM-DD>(; <detail>)?]` marking a decision, deferral or question, parsed by one grammar everywhere. Verbs: `proposed`, `decided`, `accepted`, `rejected`, `deferred`, `reopened`, `answered`, `dropped`, `open`. The judge is `user` or `agent <role>`, omitted only on `open` and `proposed`. An agent decision needs `Why:` and `Reverse:` in its paragraph and a deferral `Reopen if:`. An item's line holds one tag. A bracket followed by `(`, an unknown verb, text in a code span, fence or HTML comment, or a bracket with no ISO date is not a tag.

**Item**:
What a tag is about: a heading, or the bold lead term of a bullet or paragraph, in a Markdown record; or a whole `.log` note or `.task` comment (one tag each). A heading item's text is the heading and the first paragraph under it. Its address is `@<kind>.<name>#<slug>`, the slug (Unicode letters and digits kept) being the same function that anchors `skill:NAME#heading` links, or `<file>@<timestamp>` for a note or comment. Slugs are unique within a file.

**Document edit**:
`wk edit @<kind>.<name> --status` writes a new current status and moves the old line under it; `wk edit @<kind>.<name>#<slug> --tag` writes or replaces an item's tag, putting each label on its own line at the end of the item's paragraph (a `decided: user` item changes only by the user); `wk link --type supersedes` writes the `supersedes` line, for a declared record of the same kind other than the document itself. Each changes only the lines it must and is refused, leaving the file unchanged, when it would introduce a check diagnostic.

**Document listing**:
`wk list <kind>` lists the Markdown records of a declared kind; `wk list defer` and `wk list question` list tagged items across the repository. `wk status --decisions` prints one line per decision and filters by `--by`, `--since` and `--about`; `wk brief` adds the documents, decisions and open questions that link a Task.

**Output budget**:
The row count a text listing prints: 50 by default, then one `… and N more (--limit N or --all)` line. `--limit N` and `--all` change it for `check`, `lint`, `refs`, `list`, `status --decisions` and `show --items`; exit codes and counts come from the whole result, and `--json` is complete unless `--limit N` is given, when it adds `total`.

**Refs trailer**:
The `Refs: @proposal.rules @plan.Road` trailer of a commit message, read with git's own trailer rules (the final trailer paragraph only, `#` comments ignored). It is how a commit names the records it touched; `wk show @<kind>.<name>` lists the commits that name it, and nothing copies a commit into a file. `wk check --commit FILE` checks the subject's area against `areas` in `wiki/config.json` and that every `Refs:` link resolves.

**Item history**:
The commits that changed any line of one tagged item, found with `git log -L` on the item's lines at HEAD, oldest first, each with the tag it carried there. `wk show @<kind>.<name>#<slug>` prints it; a user decision whose text differs from its text in the oldest commit that carries the same tag is `wk lint`'s `USER_DECISION_REWORDED`.

**Note address**:
`FILE@TIMESTAMP`, such as `wiki/tasks/Road/Road.log@2026-11-09T04:02:00Z`: how `wk status --decisions` names a decision written in a `.log` note or `.task` comment. `wk show` takes it and prints that note or comment's tag, text and `file:line`; an unknown address is `QUERY_NOT_FOUND`.

**Docs migration**:
`wk migrate docs --kind KIND PATH...`: a best-effort, repeatable conversion of old-style Markdown files into Markdown records (name and dated file name, status from the title or a Status line, parenthetical decision markers as tags, `code:` path links as `@<kind>.<name>`). It writes the files it changes in `wk format`'s canonical form. What it cannot convert it reports with file and line and leaves unchanged, and the repository it leaves passes `wk check`.

**Agenda**:
`wk agenda`: one read-only view of what needs a judge, grouped by record: every `open` item with its recommendation, and every Markdown record whose status is `proposed`; agent decisions since `--since` (default 7 days) show only with `--decisions`, and the totals line counts the ones left out. Text is one line per record; a named record (`@ID` or path prefix) shows the items, each as its lead sentence (the bold `**…**` lead, else the first sentence of its text) cut to 120 characters, and `--full` adds the whole text; `--open`, `--proposed` and `--decisions` narrow the kinds; `--limit N`/`--all` cut the records with a footer. Derived from tags and statuses, never stored.

**Decision pointer**:
A note written by `wk log add LOG --decision @<kind>.<name>#<slug>`: `Decided (<judge>, <date>): <item link>, <title>`, read from the item's own `decided` or `accepted` tag. A note that carries such a tag and links an item that carries one is `DUPLICATE_DECISION`: a decision has one home.

**Item blocker**:
A Markdown item named in a Task's `blocked_by`. It blocks while its tag is `open` (or any verb other than `answered`, `decided`, `accepted`, `rejected`, `dropped`) and releases the Task after.

**Superseded by**:
`superseded_by @<address>` in a Plan, Task or Spec whose status is `superseded`: the record that replaced it, any declared record or Markdown record or item. Written by `wk edit REF --status superseded --into ADDRESS` in the replaced record, so one record can replace many; `wk show` and `wk refs` read it both ways. A Markdown record names what it replaces in its own `supersedes` line instead.

**Prose item**:
A tagged item in the prose field of a `.plan`, `.task` or `.spec` file. Its address is its owner's address and its slug (`@plan.ID#slug`, `@plan.ID.O1#slug`, `@task.EPIC.T1#slug`, `@spec.NAME#slug`), unique within the owner. `wk show OWNER --items` lists them and `wk edit OWNER#slug --tag` changes one.

**Seam**:
A convention for the join between two design records: `- **Offers** \`Name\`: ...` and `- **Needs** \`Name\` from @<kind>.<name>: ...` list items. `wk lint` reports `SEAM_UNMATCHED` and `SEAM_UNUSED` (info).

**Epic**:
A top-level work stream that groups tasks and cannot contain another Epic.

**Loop**:
The part of an Epic that says how its work is run: `skill` (its pin, `LIBRARY@REVISION`: the skills library, named by the folder of its root, and the revision that wrote it), then the `run`, `instructions`, `cadence` and `stops` sections, in that fixed order after the Epic's contract fields. An orchestrator pointed at the Epic file follows `run`.

**Note**:
An append-only, timestamped plain-text entry at the end of an Epic, recording a ruling, call, stop or event of the run. A correction is a new note linking the old one. Per-task notes stay Task comments.

**Prose block**:
The text of a description, goal, comment or note in a `.plan` or `.task` file. It reads like Markdown: a newline inside a paragraph is a space, a blank line ends a paragraph, a trailing `\` is a visible line break, and nothing is stored in trailing whitespace.

**Log file (`.log`)**:
`NAME.log`, headed `log NAME`: timestamped notes of 1 to 3 lines, append-only, every link resolving. An Epic's is `tasks/ID/ID.log`; `wk log` adds to, shows and migrates them, and `wk format` keeps them canonical. It replaces `log.task`, which is still read.

**Log**:
An Epic's `log.task`, beside its `epic.task` and headed `log <ID>`, holding only that Epic's notes. When it holds notes the Epic file holds none, and new notes are appended to it. A dangling link in any Epic note is a warning, since a note records what was true when it was written.

**Brief**:
What a lead needs for one Task, derived by `wk brief`: its phase card, the Task, one line per Spec or Plan item it links (opened with `wk show`), the Epic's constraints whose scope covers its phase, and one line per note that links any of them. Never stored.

**Phase**:
An ordered grouping of tasks within an Epic; it is not a task hierarchy level. Its optional description is the phase card (purpose, class, gates, budget), and dated comments record what happened to the phase as a whole.

**Task**:
An addressable work item that belongs to one Epic and one phase. It starts `draft`; `wk open` turns a phase's draft Tasks `open` once the Epic is `active`.

**Priority**:
Task urgency ordered from lowest to highest: low, medium, high, max.

**Label**:
A short marker attached to a task for grouping or filtering.

**Spec**:
A durable technical expectation associated with code that may outlive the work that motivated it.
