# Workflow and Spec language support

This local VS Code extension adds syntax scopes, semantic tokens, navigation, hovers, formatting and diagnostics for
.spec, .plan and .task files.

- **Records:** declarations, fields, ids, statuses, priorities, timestamps (`comment` and Epic `note` entries), the Epic
  loop (`skill LIBRARY@REVISION`, `run`, `instructions`, `cadence`, `stops`) and phase descriptions keep workflow scopes.
- **Prose is Markdown:** every prose field (descriptions, acceptance, comments, notes, the loop sections, Plan and Spec
  text) gets headings, emphasis, strikethrough, inline and fenced code (with the fence language embedded), links, lists,
  quotes and tables, scoped as VS Code's Markdown grammar scopes them, so any theme colours them like `.md` files. The
  field's indent is the base: deeper lines are prose, never indented code.
- **Links:** `@` record links, `code:PATH`, `code:PATH:LINE`, `code:PATH#TEXT`, `skill:NAME` and `skill:NAME#heading`
  have their own scopes, follow the CLI's token boundaries, and are never read inside code.
- **Diagnostics** come from the same check as `workflow check`, at the line and on the link they are about, including
  unresolved prose, code and skill links.

Build the extension from the repository root with `nub run vscode:bundle`. The grammar is generated from
`src/vscode/workflow-grammar.ts` with `nub run vscode:grammar`; don't edit `syntaxes/workflow.tmLanguage.json` by hand.
