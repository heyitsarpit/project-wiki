# VS Code extension proposal

**Status:** MVP proposal; implementation starts from the isolated `codex/vscode-extension-t5` worktree.

## User goal

Make `.spec`, `.plan`, and `.task` files pleasant to read and edit in VS Code. A Cmd/Ctrl-click or Go to Definition on a supported qualified reference should open the target declaration in its actual file and line.

## Current architecture and constraints

- `src/language/code-spec.langium` intentionally parses a generic physical-line tree: `SpecFile -> SpecLine*`, where a line has optional `indentation` and opaque `content`. Do not replace this with a second parser or change the artifact grammar just for editor support.
- `src/language/code-spec-module.ts` currently builds Langium core services with `EmptyFileSystem`; no Node language-server process, VS Code client, or extension manifest exists yet.
- `langium-config.json` currently registers only `.spec`; the extension must also register `.plan` and `.task` using the same language ID and grammar.
- `@spec`, `@plan`, and `@task` spellings are parsed by `src/spec-references.ts`, not as Langium cross-reference AST nodes. Langium's default definition/reference/rename providers therefore cannot resolve them automatically. Add a focused custom definition provider over the existing admitted models.
- Resolve `@spec.<id>.<object>` by scanning the path list in root `spec.index` and parsing those files; never infer a `.spec` path from its basename. Resolve plans by `workflow/plans/<id>.plan`. Resolve tasks by reading the Epic's phase files under `workflow/tasks/<epic>/*.task`; a task ID does not identify its phase file. Use existing declaration `line` values and compute only the identifier character range from the original line.
- Current `parseQualifiedReference` supports `spec`, `plan`, and `task`, but not `phase`; phase references remain out of the MVP.

## Styling model

VS Code editor text is styled through TextMate scopes and semantic tokens, not CSS. CSS belongs in a Webview if one is added later. Use TextMate for instant lexical coloring (artifact headers, section headings, field keys, logical references, IDs, statuses, and priorities). Add LSP semantic tokens for parser/model-backed declarations and references. Colors remain theme-controlled; use standard scopes/token types and fallback mappings so the extension works across themes.

The generic `LineContent` grammar has little structural vocabulary for generated syntax highlighting. Keep the parser unchanged; use a focused presentation-only TextMate grammar and semantic-token provider over the existing parser/model. Do not claim line-oriented regex tokenization is the semantic parser.

## MVP scope

1. An extension package and activation path that launches a Node Langium language server for `.spec`, `.plan`, and `.task` documents.
2. Readable TextMate scopes for the common structural and logical-reference syntax, plus semantic tokens for declaration/reference roles where existing models provide enough information.
3. A custom `DefinitionProvider` that recognizes the reference under the cursor, resolves it through repository discovery and existing parsers/models, and returns the exact file and declaration range.
4. Deterministic tests for all supported reference families and for styling token roles. Extension-host smoke verification proves the contributed language, server activation, and definition provider work in VS Code.

## Deferred features

After the MVP is stable, prioritize repository diagnostics, hover previews, document outline, completion/snippets, Find All References, a Workflow Explorer, CodeLens for task readiness/progress, and safe code actions/formatting. Defer cross-file ID rename until a complete reference index and conflict-previewed transactional update are available.

## TDD and acceptance criteria

- Test the visible seams: the extension classifies structural/reference tokens and a definition request on a reference returns the exact target URI and declaration line.
- Use paired repository fixtures with multiple directories containing same-basename `.spec` files; `spec.index` must choose by full path. Include each supported `@spec`, `@plan`, and `@task` kind, unresolved targets, duplicate IDs, stale/missing index, CRLF/LF, and cursor positions on the `@` and each identifier component.
- Reuse `parseLayout`, `buildSpecModel`, `parsePlan`, `parseEpicTask`, `parsePhaseTasks`, and `parseQualifiedReference`. Do not hand-parse full physical lines to recover declarations.
- Run focused unit tests and a VS Code Extension Development Host smoke test. Package a local VSIX and install only into an isolated profile; do not publish.

## Implementation sequence

- T5.2a: extension/server shell and language registrations.
- T5.2b: lexical TextMate grammar plus semantic tokens and exact token tests.
- T5.3a: spec-index-backed definition for spec declarations.
- T5.3b: plan, Epic, phase, and task declaration mapping and exact definition tests.
- T5.3c: Extension Development Host smoke test and local VSIX package proof.

## References

- [Langium: Building an Extension](https://langium.org/docs/learn/minilogo/building_an_extension/)
- [Langium: Configuration via Services](https://langium.org/docs/reference/configuration-services/)
- [Langium: Document Lifecycle and cross-reference linking](https://langium.org/docs/reference/document-lifecycle/)
- [Langium: Semantic tokens](https://langium.org/docs/recipes/keywords-as-identifiers/)
- [VS Code: Syntax Highlight Guide](https://code.visualstudio.com/api/language-extensions/syntax-highlight-guide)
- [VS Code: Semantic Highlight Guide](https://code.visualstudio.com/api/language-extensions/semantic-highlight-guide)
- [VS Code: Extension integration testing](https://code.visualstudio.com/api/working-with-extensions/testing-extension)
