---
name: workflow-cli
description: >-
  Read and mechanically edit workflow Plans, Tasks, and Specs.
  Use for CLI queries, edits, links, formatting, and validation.
  Excludes writing style and content quality.
---

# Workflow CLI

## Defaults

- Read files for authored context. Query the CLI for graph facts.
- Use CLI edits for short fields. Use links for relationships.
- Edit files directly for structure or small changes inside existing prose.
- Replace long fields through file or stdin input.
- Format and validate after each coherent edit batch.

## Repository

- Commands default to the current directory. Run from the repository root or pass `--root DIR`.
  The root directory must exist. Create it before initializing a new location.
- Run `workflow init` only when setup is needed.
  It creates directories and rebuilds `workflow/spec.index`. It creates no artifacts.
- Run `workflow check` when entering an unfamiliar repository.
  Direct reading still works when validation fails.
- Read `workflow --help`. It lists commands, flags, and examples together.
  Use `workflow COMMAND --help` for route details.
- In a source checkout, invoke `node /absolute/path/to/dist/workflow-cli-bootstrap.js`.
  If missing or stale, run `nub install`, then `nub run build` from the checkout.

## Read

- Open Plan, Task, and Spec files for exact text.
- Use `workflow list task --ready` for runnable work. Use `workflow next` for one suggestion.
- Inspect blockers: `workflow show @task.Example.T1 --why`.
  Inspect hierarchy: `workflow show @epic.Example --tree`.
- Discover Specs: `workflow list spec`. Inspect citations: `workflow refs @spec.Example`.
- Queries validate the whole repository. Invalid state yields diagnostics, not partial results.
  Read the reported files to repair it.

Task filters combine: `--text`, `--status`, `--epic`, `--phase`, `--assignee`,
`--priority`, `--label`.
Choose `--ready` or `--blocked`. Spec lists accept no filters.
Plans have no list/show route. Read `workflow/plans/ID.plan` directly.
Ready work is an `open` leaf in an `active` Epic with no unresolved blockers or future defer date.
Assignment does not make a task ready. Starting it removes it from ready/next results.

## Edit

- Read existing content first. `--file` replaces the whole field.
- Use `--set` for short values. Quote arguments containing spaces or brackets.
- Use direct edits for Plan objects, Spec bodies, and partial prose changes.
- CLI mutations validate current and proposed state. Validate after direct edits.
- Keep IDs stable. Use full canonical references at the CLI boundary.

```sh
workflow edit @task.Example.T1 --set status=in_progress --set assignee=agent-a
workflow edit @task.Example.T1 --set 'title=Handle expired links'
workflow edit @task.Example.T1 --set assignee=
```

An empty value clears a supported nullable field.
Starting a task does not claim exclusive ownership.
Task statuses: `draft`, `open`, `in_progress`, `review`, `done`, `tombstone`.

### Long text

- Use a quoted heredoc for a new replacement. Quoting prevents shell expansion.
- Use `--file FIELD=PATH` when text already exists or several fields need inputs.
- Use stdin for one field per command. Supply files for remaining fields.
  Input paths resolve from the process directory, not `--root`.
- Keep scratch `.spec`, `.plan`, and `.task` files outside the artifact repository.
- Read [artifact mechanics](references/artifacts.md) for fields, comments, and direct edits.

```sh
workflow edit @task.Example.T1 --file description=- <<'TEXT'
Handle expired links. Preserve literal $tokens and `code`.

Resources:
- docs/login-recovery.md
TEXT
```

```sh
workflow edit @task.Example.T1 \
  --file description=/tmp/description.txt \
  --file acceptance=/tmp/acceptance.txt
```

## Create and link

- Reuse existing Epics and phases. Create containers only when needed.
- Task creation needs an Epic, phase, title, status, and priority.
  Omit `--id` to allocate a task ID. Read the returned ID.
- Spec creation needs a safe repository-relative `.spec` path, status, basis, and location.
  It updates `workflow/spec.index`.
- Both link endpoints must exist. The source stores the relationship to the target.
- Prose mentions and resource links do not create graph edges.

```sh
workflow create task --epic Example --phase P1 \
  --set 'title=Handle expired links' --set status=open --set priority=medium
# T2 waits for T1.
workflow link @task.Example.T2 @task.Example.T1 --type blocked-by
workflow unlink @task.Example.T2 @task.Example.T1 --type blocked-by
```

Read [artifact mechanics](references/artifacts.md) for creation and relationship rules.
Read [current limits](references/limits.md) if a documented operation is refused.

## Finish an edit batch

1. Format each changed artifact: `workflow format PATH --write`.
2. Validate the repository: `workflow check`.
3. Review the diff. Check content, IDs, and relationships.

- Use `workflow format PATH --check` for read-only verification.
  Use repository-wide checks at handoff or in CI.
- Formatting requires exactly one of `--check` or `--write`.
  Indentation defaults to four spaces. `--indent-width 2` selects two.
  Use the same width for later checks; the flag applies only to that invocation.
- Fix invalid syntax and references before formatting.
  Unrelated invalid artifacts can block targeted formatting.
- Preserve formatter-produced trailing whitespace. It carries continuation data.
- Mark a task done only when acceptance is met: `workflow edit REF --set status=done`.
  Verify that edit too.

## Repair and advanced use

- Read diagnostics before retrying. `check` changes nothing.
  If parsing fails, repair the source directly. CLI edits cannot bypass invalid state.
- For a stale index, preview `workflow index --dry-run`, then run `workflow index`.
- Preview cleanup, migration, and import with `--dry-run`.
  Inspect file state after interrupted writes.
- Use leaf `--json` when structured results help. Prefer ordinary commands for routine work.
- Read [advanced mechanics](references/advanced.md) for transfer, cleanup, and typed requests.

Exit codes: 0 success; 1 validation/refusal or formatting needed; 2 usage error.
