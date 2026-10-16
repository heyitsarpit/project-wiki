# Advanced mechanics

## Transfer

- Export emits a versioned JSON envelope. It contains authored artifact content.
- `workflow export --output FILE` saves the envelope.
- `workflow import --dry-run < FILE` previews import. Omit `--dry-run` to apply.
- Import creates files and regenerates the index. It does not overwrite differing content.
- Export excludes `workflow/spec.index`, Markdown-wrapped Specs, and unrelated files.

## Repair

- `index` rebuilds sorted discovered `.spec` paths. It does not fix malformed Specs.
- Cleanup removes only tombstones marked for cleanup with no incoming references.
- Editing or unlinking can also prune eligible tombstones immediately.
  Inspect the task and incoming links before marking cleanup or removing its last link.
  Check the resulting task set; a success message need not mean the task still exists.
- `index`, `cleanup`, and `migrate spec-refs` write unless `--dry-run` is present.
- Dry runs preview changes. They are not completed mutations.

## Markdown Spec fences

- Formatting supports one closed `spec` fence in a Markdown file.
- Use `workflow format notes.md --write`, then repeat with `--check`.
- The formatter preserves surrounding Markdown. It is not a general Markdown formatter.
- Fenced Specs do not appear in `list spec` or the `.spec` index/export routes.
  Use standalone `.spec` files for repository graph queries and traceability.

## Legacy Spec references

- Migration repairs old reference syntax in structured Spec fields, not arbitrary prose.
- Example: legacy `proven_by T1 T2` becomes `proven_by [@T1, @T2]`.
- Example: a legacy coverage heading `R1` becomes `@R1`.
- Use migration only for actual legacy files. Do not author new files in that syntax.

## Structured output

- Leaf `--json` changes output. It does not change the selected command.
- `workflow --json < request.json` instead reads one typed version-1 request.
- Typed request operation names retain prefixes, such as `query.show` and `write.edit.task`.
- `query.batch` is protocol-only. It reads one validated snapshot and cannot batch writes.
- This request reads a task. Replace the root and reference before use.

```json
{
  "version": 1,
  "op": "query.show",
  "root": "/absolute/path/to/repository",
  "input": { "reference": "@task.Example.T1", "why": true }
}
```

Run `workflow --json < request.json`. Do not mix typed stdin with leaf command arguments.
Read [the protocol reference][protocol] for operations beyond this example.

[protocol]: ../../../../docs/workflow-cli.md#output-json-and-typed-stdin-protocol
