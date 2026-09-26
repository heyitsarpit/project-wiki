# Migration notes

Text before the embedded spec remains authored Markdown.

```spec
spec MarkdownMigration
status proposed
basis migration fixture
location src/markdown-migration.ts
requirements
    R1
        source embedded migration input
        must preserve fence surroundings
owner MarkdownService
    invariants
        I1 The embedded invariant cites [@spec.MarkdownMigration.R1]
coverage
    @spec.MarkdownMigration.R1
        enforced-by [@spec.MarkdownMigration.I1]
        proven-by [@spec.MarkdownMigration.T1]
tests
    T1 embedded proof
```

Text after the embedded spec remains authored Markdown.
