# VS Code extension proposal

**Status:** The extension MVP is delivered as T5. The approved reference, styling, inline-code, label, and hover follow-ups are listed in task.md.

## User goal

Make .spec, .plan, and .task files pleasant to read and edit in VS Code. Go to Definition on a supported bare same-file or qualified cross-file reference opens the target declaration in its actual file and line.

## Current architecture and constraints

- The Langium grammar parses a generic physical-line tree: `SpecFile -> SpecLine*`, where a line has optional indentation and opaque content. Keep it as the only physical-line parser; do not change the artifact grammar just for editor support.
- The VS Code extension uses the shared Langium language server for .spec, .plan, and .task documents.
- Reference spellings are parsed by `src/spec-references.ts`, not as Langium cross-reference AST nodes. Langium's default definition/reference/rename providers do not resolve them automatically, so focused custom providers use admitted models.
- For the T5.4 bare-reference follow-up, resolve `@<id>` against declarations in the current source file only. Qualified .spec targets use the path list in root workflow/spec.index; never infer a .spec path from its basename. Resolve plans through workflow/plans/<id>.plan and tasks through workflow/tasks/<epic>/*.task. Use existing declaration line values and calculate only the identifier range from the original line.
- The follow-up contract keeps qualified spec, plan, and task forms supported. A qualified form that resolves to the current document is accepted and formatter output is bare `@<id>`; cross-file output remains qualified. Bare IDs never fall back to repository-wide lookup. Phase references remain out of scope unless the language model accepts them.

## Styling model

VS Code editor text is styled through TextMate scopes and semantic tokens, not CSS. CSS belongs in a Webview if one is added later. Keep syntax-aware scopes and semantic declaration/reference tokens. Bold declaration IDs, section labels, title values, and Markdown bold spans; keep Markdown emphasis italic and references regular. Give every key/value attribute key the active theme's default string foreground, including `satisfies` and `derives_from`. Leave prose values unscoped so they resolve to each theme's editor foreground, and use Markdown's native scope for inline code. Keep title and reference foregrounds distinct through theme-native scopes, with titles bold and references regular; do not define extension-owned foreground colors. Use an unparented `workflowReference` semantic type mapped to the existing TextMate reference scope so generic variable semantic colors cannot recolor references.

Use TextMate for instant lexical coloring and LSP semantic tokens for parser/model-backed declarations and references. The generic LineContent grammar has little structural vocabulary for generated highlighting, so use a presentation-only TextMate grammar over the existing model rather than treating regex scopes as semantic parsing.

## MVP scope

1. The extension package and activation path launch a Node Langium language server for .spec, .plan, and .task documents.
2. TextMate scopes classify common structural and logical-reference syntax; semantic tokens classify declaration/reference roles where existing models provide enough information.
3. A custom DefinitionProvider resolves references through repository discovery and existing parsers/models, returning the exact target file and declaration range.
4. Deterministic tests cover supported reference families and styling token roles; Extension Development Host verification proves language registration, server activation, and definition behavior in VS Code.

## Approved follow-up requirements

- Keep syntax-aware TextMate scopes and semantic declaration/reference mappings across themes. Bold declaration IDs, section labels, title values, and Markdown bold spans; italicize Markdown emphasis; keep references regular; and use the active theme's default string foreground for every key/value attribute key, including `satisfies` and `derives_from`. Leave prose values at the theme's editor foreground and inline code on Markdown's native code scope. Keep title and reference colors distinct using theme-native scopes, with titles bold and references regular, without setting extension-owned foreground colors. Use an unparented `workflowReference` semantic type with TextMate reference-scope fallback.
- Follow the built-in VS Code Markdown extension's inline-code tokenization and token scopes for backtick-delimited inline code in artifact prose. Code spans take precedence over reference coloring inside the span.
- A bare same-file reference opens its declaration in the current document. Qualified references continue to navigate across files.
- A reference hover uses VS Code's standard hover UI to show resolved target content.
- An enum-valued attribute hover documents allowed values and meanings. Task status help: draft=being prepared; open=not started, with readiness depending on dependencies; in_progress=active; review=awaiting review; done=complete; tombstone=deleted but retained for references/cleanup. Priority help documents low, medium, high, and max in increasing urgency. Spec status hover values are proposed, accepted, and superseded; their help copy is proposed=under consideration, accepted=adopted/current, and superseded=replaced by a newer spec. Spec-status descriptions are UI help copy, not a schema-rule change.

## Deferred features

After these refinements, prioritize diagnostics, completion/snippets, document outline, Find All References, a Workflow Explorer, CodeLens for task readiness/progress, and safe code actions/formatting. Defer cross-file ID rename until a complete reference index and conflict-previewed transactional update are available.

## TDD and acceptance criteria

- Test Go to Definition for bare same-file references at multiple cursor positions, and preserve qualified cross-file locations, including same-basename specs, missing/stale index, duplicate IDs, LF/CRLF, and cursor positions.
- Test token roles separately from definition behavior.
- Test standard reference hovers for local and cross-file targets; test enum hovers against the allowed values and exact help copy above.
- Test titles, values, syntax keywords, and attribute names in the Extension Development Host under Light+, Dark+, and High Contrast themes; verify inline-code scopes and that references inside code spans are not styled as references.
- Reuse parseLayout, buildSpecModel, parsePlan, parseEpicTask, parsePhaseTasks, and parseQualifiedReference; do not hand-parse whole physical lines to recover declarations.
- Package and install a local VSIX for a reproducible smoke test; do not publish.

## Implementation sequence

- T5.2a: extension/server shell and language registrations (delivered in the MVP).
- T5.2b: lexical TextMate grammar, semantic tokens, and token tests (delivered in the MVP).
- T5.3a: spec-index-backed definition for spec declarations (delivered in the MVP).
- T5.3b: plan, Epic, phase, and task declaration mapping and exact definition tests (delivered in the MVP).
- T5.3c: Extension Development Host smoke test and local VSIX package proof (delivered in the MVP).
- T5.4: bare same-file Go to Definition and exact target-range tests.
- T5.5: multi-theme semantic styling and rendering tests.
- T5.6: inline-code highlighting that follows Markdown extension scopes.
- T5.7: standard hovers for reference target content and enum values/meanings.

## References

- [Langium: Building an Extension](https://langium.org/docs/learn/minilogo/building_an_extension/)
- [Langium: Configuration via Services](https://langium.org/docs/reference/configuration-services/)
- [Langium: Document Lifecycle and cross-reference linking](https://langium.org/docs/reference/document-lifecycle/)
- [Langium: Semantic tokens](https://langium.org/docs/recipes/keywords-as-identifiers/)
- [VS Code: Syntax Highlight Guide](https://code.visualstudio.com/api/language-extensions/syntax-highlight-guide)
- [VS Code: Semantic Highlight Guide](https://code.visualstudio.com/api/language-extensions/semantic-highlight-guide)
- [VS Code: Extension integration testing](https://code.visualstudio.com/api/working-with-extensions/testing-extension)
