# Workflow and Spec for VS Code

A local VS Code extension (version 0.3.1) for `.spec`, `.plan` and `.task` files: syntax scopes, semantic tokens,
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

## Build

From the repository root:

```sh
nub run vscode:bundle     # build the extension into vscode/dist
nub run vscode:grammar    # regenerate the grammar from src/vscode/workflow-grammar.ts
```

Do not edit `syntaxes/workflow.tmLanguage.json` by hand; it is generated.
