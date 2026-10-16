# Artifact mechanics

## Paths and references

| Artifact | Path | Reference |
| --- | --- | --- |
| Plan | `workflow/plans/ID.plan` | `@plan.ID` |
| Plan object | Inside its Plan | `@plan.ID.O1`, `@plan.ID.D1`, `@plan.ID.V1` |
| Epic | `workflow/tasks/EPIC/epic.task` | `@epic.EPIC` |
| Phase | `workflow/tasks/EPIC/P1.task` | `@phase.EPIC.P1` |
| Task | Inside its phase file | `@task.EPIC.T1` |
| Spec | Distributed `.spec`; recorded in `workflow/spec.index` | `@spec.ID` |

- Paths locate files. References identify objects.
- Read neighboring syntax before direct edits. Preserve nesting. Use spaces.
- Supported text blocks can contain headings, bullets, tables, links, and examples.
  Do not invent top-level fields.
- New or moved Specs need an updated index. Preview `workflow index --dry-run`.

## Creation

- Plan: required ID, title, goal. Optional status. No object creation route.
- Epic: required ID, title, nonempty status. Use `active` for runnable work.
- Phase: required owning Epic and title. ID can be generated.
- Task: required Epic, phase, title, status, priority. ID can be generated.
- Spec: required ID, safe relative `.spec` path, status, basis, location.
  Create the destination directory first.
  `--file body` contains sections below metadata. Do not include `spec ID` or header fields.

Priorities: `max`, `high`, `medium`, `low`.
Spec statuses: `proposed`, `accepted`, `superseded`.
Creation does not automatically link an Epic to a Plan.

```sh
workflow create plan --id Example --set 'title=Example plan' --file goal=- <<'TEXT'
Deliver the example.
TEXT
workflow create epic --id Example --set 'title=Example work' --set status=active
workflow create phase --epic Example --set 'title=Implementation'
```

## Edit fields

- Plan: `title`, `status`, `goal`. Directly edit outcomes, decisions, constraints, questions, verification.
- Epic: `title`, `status`, `description`, `blocked_by`, `derives_from`.
- Phase: `title`.
- Task: `title`, `status`, `priority`, `assignee`, `labels`, `defer_until`, `description`,
  `acceptance`, `comment`, `deleted_at`, `deletion_reason`, `cleanup_when_unreferenced`.
- Spec: `status`, `basis`, `location`, `realized_by`, `derives_from`, `provides`.

- Task relationships use `link`/`unlink`. Task `work_type` is create-only in the CLI.
- Spec creation accepts `--file body=PATH|-`. Spec editing does not.
  Edit requirements, declarations, tests, and other body sections directly.
  Use the [Spec guide][spec-guide] for a valid requirement and pending-coverage example.
- Array input differs between create and edit. Do not reuse one route's syntax blindly.
  Create task labels with `--set 'labels=[backend, recovery]'`.
  Edit task labels with `--set labels=backend --set labels=recovery`.
  Editing replaces the label list. Labels must be identifiers.
- Edit Epic or Spec provenance with repeated `--set derives_from=@plan.Example` values.
  Create Epic array fields with DSL arrays, such as `--set 'derives_from=[@plan.Example]'`.
- Use [the inventory][inventory] for less common field syntax.

## Defer dates

- Use `--set defer_until=2099-01-01`. The format is `YYYY-MM-DD`.
- A future defer date excludes a task from ready/next. Inspect it with `show REF --why`.
- Clear the date with `--set defer_until=`.

## Comments

- Comments append timestamped text. They do not replace the description.
- Supply an ISO-8601 timestamp with a UTC offset and a text input.

```sh
workflow edit @task.Example.T1 \
  --set comment=2026-10-01T12:00:00+05:30 --file comment=- <<'TEXT'
Checked expiry. Recovery still needs implementation.
TEXT
```

## Relationships

| Type | Source → target |
| --- | --- |
| `blocked-by` | Task or Epic → task |
| `parent` | Task → task in the same Epic; at most one parent |
| `derives-from` | Task or Epic → Plan or Plan object |
| `satisfies` | Task → existing Plan outcome |
| `spec-trace` | Spec → task or Plan reference |

- `satisfies` needs an outcome, not a Plan root.
- Spec trace links update the Spec's `derives_from` metadata.
- Unlinking may also clean up eligible unreferenced tombstones.

[inventory]: ../../../../docs/workflow-cli.md

[spec-guide]: ../../workflow-writing/references/specs.md
