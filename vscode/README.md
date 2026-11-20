# Workflow and Spec for VS Code

A local VS Code extension (version 0.4.1) for `.spec`, `.plan` and `.task` files: syntax scopes, semantic tokens,
navigation, hovers, formatting and diagnostics. It needs VS Code 1.91 or newer. Workflow `.log` files get the same features
(scopes, go to definition and hover on `@` and `code:` links, diagnostics, formatting): the extension claims a `.log` file only under `wiki/tasks/<ID>/` or `wiki/specs/`, or when its first line is
`log NAME`, never every `*.log` file. Its bundled daemon reports the same build id as the `wk` CLI, so `wk` accepts it.

## Features

- **Records:** declarations, fields, ids, statuses, priorities and timestamps (`comment` and Epic `note` entries) keep
  workflow scopes. So do the Epic loop (`skill LIBRARY@REVISION`, `run`, `instructions`, `cadence`, `stops`) and phase
  descriptions.
- **Prose is Markdown:** every prose field (descriptions, acceptance, comments, notes, the loop sections, Plan and Spec
  text) gets headings, emphasis, strikethrough, inline and fenced code (with the fence language embedded), links,
  lists, quotes and tables. They use VS Code's Markdown grammar scopes, so any theme colours them like `.md` files. The
  field's indent is the base: deeper lines are prose, never indented code.
- **Line breaks:** a newline inside prose is a space, so a wrapped paragraph needs no marker; a trailing `\` is the one
  visible line break and has its own scope.
- **Links:** `@` record links, `code:PATH`, `code:PATH:LINE`, `code:PATH#TEXT`, `code:PATH?` (a file not yet written),
  `skill:NAME` and `skill:NAME#heading` have their own scopes, follow the CLI's token boundaries, and are never read inside code.
- **Diagnostics:** the same check as `wk check`, at the line and on the link they are about, including
  unresolved prose, code and skill links.

## Markdown records

Markdown files under the records folder (`**/wiki/**/*.md`) are records the `wk` CLI reads, and the extension serves
them too. Markdown stays VS Code's own language, with its own grammar and formatter; the extension adds providers for
these files only, and none for Markdown elsewhere.

- **Diagnostics:** the findings `wk check` reports for a record (frontmatter, tags, dangling links) at the same code,
  line and message, on the link when a link is the finding.
- **Go to definition:** `@kind.name` goes to the record's `<kind> <name>` frontmatter line; `@kind.name#slug` and
  `@#slug` go to the item's line. This works from a `.plan`, `.task` or `.log` and from a Markdown record. An undeclared
  kind or a missing name has no definition.
- **Hover:** a record link shows its kind, name, title and current status (value, judge, date); an item link shows its
  tag and the first line of its text.
- **Find references:** on a record or an item, or on a link to one, lists the same links as `wk refs`.
- **Highlighting:** an injection grammar scopes tags (`[decided: user 2026-11-20; detail]`: brackets, verb, judge, date
  and detail) and `@kind.name`, `@kind.name#slug` and `@#slug` links in Markdown, `.plan`, `.task`, `.spec` and `.log`
  prose. Text in code spans and fences is left alone.

## Build

From the repository root:

```sh
nub run vscode:bundle     # build the extension into vscode/dist
nub run vscode:grammar    # regenerate the grammars from src/vscode/workflow-grammar.ts
```

Do not edit `syntaxes/workflow.tmLanguage.json`, `workflow-log.tmLanguage.json` or `workflow-record-tags.tmLanguage.json`
by hand; they are generated.
