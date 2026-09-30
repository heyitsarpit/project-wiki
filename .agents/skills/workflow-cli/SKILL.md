---
name: workflow-cli
description: Use this repository's workflow CLI to validate and inspect Plans, Epics, Tasks, and Specs; create or edit artifacts; manage links; and format or repair workflow files. Use when working with the workflow command or repository-native workflow artifacts.
---

# Workflow CLI

## Getting started

1. Discover the command tree with `workflow --help`. Add `--help` to the command you need, such as `workflow query --help` or `workflow write create task --help`; help becomes more specific as you descend. Bare `workflow` also shows help.
2. Select the repository that owns the artifacts. Commands default to the **current directory**, so run from its root or pass `--root /absolute/path/to/repository`. `workflow check /path/to/repository` is an alternative, but do not combine that positional root with `--root`.
3. Run `workflow check` before reading or changing that repository. A successful check prints `Repository is valid.`; otherwise use its file, line, diagnostic code, and message to resolve the reported problem.

When the executable is unavailable in a source checkout, run `nub run build` from this project and replace `workflow` in the examples with `node /absolute/path/to/checkout/dist/workflow-cli.js`. The build needs the checkout's dependencies. Keep the executable's path separate from `--root`: the latter selects the artifact repository, which can be a different directory. This checkout's `design/workflow-exercise` is a self-contained example repository; checking the surrounding project selects a larger, different set of artifacts.

The five command families are `check` (validate), `query` (read), `write` (create/edit/link), `repair` (format/index/cleanup/migrate), and `data` (export/import).

**Validation controls the result.** Every query checks the full selected repository and fails closed: invalid state yields diagnostics and no partial rows, even when the requested artifact is valid. Mutations check the current state and validate the proposed repository before a transactional write. Do not treat a failed command as applied. Use the repair appropriate to the diagnostic; `check` itself changes nothing.

## Essential commands: inspect first

| Need | Command | What it returns |
| --- | --- | --- |
| Validate the selected repository | `workflow check` | Artifact, reference, graph, and `spec.index` diagnostics |
| Find runnable work | `workflow query list task --ready` | Ready tasks; add `--epic Example` to narrow the work |
| Understand a task | `workflow query show @task.Example.T1 --why` | Task fields, readiness reasons, and unresolved blockers |
| Choose the next task | `workflow query next --epic Example` | At most one ready leaf, ranked by priority then stable natural task key |
| Discover Specs | `workflow query list spec` | Spec IDs, status, and repository-relative paths |

`next` is a read-only suggestion; starting work requires an explicit status edit. Ready tasks must be unfinished leaves with no unresolved task or ancestor blockers and no future defer date. Priorities are `max`, `high`, `medium`, `low`, in that order.

For a broader view, use `workflow query list task` or `workflow query list epic`. Task filters include `--text TEXT` (search IDs/titles/descriptions), `--status STATUS`, `--epic ID`, `--phase P1`, `--assignee NAME`, `--priority high`, and `--label LABEL`. Filters combine. `--ready` and `--blocked` are mutually exclusive. Epic lists accept text/status/Epic filters; **Spec lists accept no filters**. See leaf help for the complete filter set.

### Artifact names and references

A **Plan** records a goal and addressable outcomes, decisions, constraints, and questions in `workflow/plans/ID.plan`. An **Epic** groups work in `workflow/tasks/EPIC/epic.task`; its **phases** contain tasks in `workflow/tasks/EPIC/P1.task`. A **Spec** is a contract with metadata, declarations, requirements, and evidence; `.spec` paths are recorded in `spec.index`.

| Artifact | Reference | Typical use |
| --- | --- | --- |
| Task | `@task.Example.T1` | Show, edit, or link a task |
| Phase | `@phase.Example.P1` | Show its tasks or edit its title |
| Epic | `@epic.Example` | Show hierarchy or edit Epic metadata |
| Plan / outcome | `@plan.Example` / `@plan.Example.O1` | Edit a Plan / target an existing outcome with `satisfies` |
| Spec | `@spec.Login` | Show, edit metadata, or inspect links |

Replace example IDs with IDs returned by queries. IDs are stable identifiers, separate from titles. Use full canonical references at the CLI boundary; link commands take one source and one target, without grouped-reference shorthand.

`workflow query show @epic.Example --tree` shows the Epic hierarchy. `workflow query show @phase.Example.P1` shows phase tasks and progress. `--tree` and `--why` cannot be combined; `--why` is task-only. Plan references are supported by edit/link routes, not `query show`.

### Read a Spec and its links

```sh
workflow query list spec
workflow query show @spec.Login
workflow query references @spec.Login
```

`show` requires a whole Spec reference (`@spec.ID`), without `--tree` or `--why`. It projects the parsed metadata and populated sections, including requirements, declarations, operations, coverage, attacks, tests, and composition. Read the returned file path when you need the exact authored text.

`references` also requires a whole Spec reference. It reports **incoming** citations targeting the Spec or its objects and **outgoing** citations authored in that Spec, with source path, line, target, and relation kind. A local citation can appear in both directions; the results include references to the Spec's objects as well as its root. These are links present in the authored artifacts, not inferred code dependencies.

With `--json`, list returns `specs` entries containing `name`, `filePath`, and `header`; show returns `spec`; references returns `reference`, `filePath`, `incoming`, and `outgoing`. Each reference row contains `sourcePath`, `line`, `target`, and `kind`. Human list rows look like `@spec.Login [proposed] specs/Login.spec`.

## Common workflows

### Work on an existing task

1. Find work with `workflow query list task --ready` or `workflow query next`.
2. Read `workflow query show @task.Example.T1 --why` and its linked artifacts.
3. Record the start with `workflow write edit @task.Example.T1 --set status=in_progress`.
4. Update the task as work progresses; when the intended work is complete, use `workflow write edit @task.Example.T1 --set status=done`.

Task statuses are `draft`, `open`, `in_progress`, `review`, `done`, and `tombstone`. A status update is a validated file edit; it provides no atomic claim or ownership lock. Set `--set assignee=NAME` when an assignee is useful. Inspect the graph again after changing blockers or task status.

### Create a task in an existing Epic

```sh
workflow write create phase --epic Example --id P2 \
  --set 'title=Login implementation'
workflow write create task --epic Example --phase P2 --id T2 \
  --set 'title=Implement login' --set status=open --set priority=high \
  --file description=/tmp/login-description.txt \
  --file acceptance=/tmp/login-acceptance.txt
```

The Epic must exist; this example creates a new phase before inserting its task. Task creation requires `--epic` and `--phase`. `--id` chooses a stable task ID; omit it to allocate the next unused ID and read the returned ID before subsequent commands. `title`, `status`, and `priority` are required. Optional creation fields include labels, assignee, work type, defer date, and relationships; inspect `workflow write create task --help` and the full inventory for their syntax.

Use `--set FIELD=VALUE` for short values, quoting the complete argument when it contains spaces or brackets. Use `--file FIELD=PATH` for multiline text. `--file FIELD=-` reads that one field from stdin; only one field can consume stdin. File inputs resolve from the process's current directory, while artifact paths belong to the selected repository root. Editing description or acceptance uses the same flags:

```sh
workflow write edit @task.Example.T2 --set priority=medium \
  --file acceptance=/tmp/login-acceptance.txt
workflow write edit @task.Example.T2 --set assignee=
```

The empty assignee value clears that nullable field. Use one value per scalar field; array syntax varies by route, so check the inventory before supplying several values. Task relationships are changed through `write link`, rather than task `write edit`.

### Create the containers when needed

```sh
workflow write create plan --id Example --set 'title=Login experience' \
  --file goal=/tmp/login-goal.txt
workflow write create epic --id Example --set 'title=Deliver login' \
  --set status=active
workflow write create phase --epic Example --id P1 \
  --set 'title=Implementation'
```

Plans can exist independently; creating an Epic does not automatically connect it to a Plan. Phase `--id` can also be omitted to allocate an ID. The Plan argv creator exposes title, optional status, and goal; it does not create outcome/decision objects. For a richer Plan, author the full DSL source and validate/format it, or use the typed create protocol described in the inventory. Do not invent a `write create outcome` route.

### Create or edit a Spec

```sh
workflow write create spec --id Login --path specs/Login.spec \
  --set status=proposed --set 'basis=Requested login behavior' \
  --set location=src/login.ts --file body=/tmp/login-body.txt
workflow write edit @spec.Login --set status=accepted \
  --set realized_by=src/login.ts
```

`status`, `basis`, and `location` are required metadata. Spec statuses are `proposed`, `accepted`, and `superseded`; use a status that reflects the contract's actual state. `basis` explains where the contract came from; `location` identifies the subject's location. `realized_by` records implementation locations. The body file contains the DSL sections below the metadata and can be omitted for an initial metadata-only Spec.

`--path` must be a safe repository-relative `.spec` path: no absolute path, traversal, protected directory, or existing target. Creation updates `spec.index` in the same mutation. The file's declared ID must be unique. This route creates `.spec` files, not Markdown fences.

`write edit @spec.ID` changes metadata (`status`, `basis`, `location`, `realized_by`, `derives_from`, `provides`), not declaration/body text. To change requirements or other sections, read and edit the artifact at the returned path, then run `check` and `repair format`. Direct file edits do not receive the CLI mutation preflight.

### Manage dependencies and traceability

```sh
workflow write link add @task.Example.T2 @task.Example.T1 --type blocked-by
workflow write link remove @task.Example.T2 @task.Example.T1 --type blocked-by
workflow write link add @spec.Login @task.Example.T2 --type spec-trace
```

The **source** stores the relationship to the **target**. The first command means T2 is blocked by T1. Adding/removing one link validates its endpoints, allowed direction, cardinality, and resulting graph.

| `--type` | Source → target | Meaning |
| --- | --- | --- |
| `blocked-by` | Task or Epic → task | Source waits for target |
| `parent` | Task → task in the same Epic | Target is source's parent; at most one parent |
| `derives-from` | Task or Epic → Plan or Plan object | Work derives from that Plan context |
| `satisfies` | Task → existing Plan outcome, e.g. `@plan.Example.O1` | Work fulfills the outcome |
| `spec-trace` | Spec → task or Plan reference | Add traceability in the Spec's `derives_from` metadata |

Both endpoints must already exist. `satisfies` needs an outcome object, not just a Plan root. Removal may also clean up eligible unreferenced tombstone tasks. Use `query show TASK --why` to inspect blocker effects and `query references SPEC` for Spec citations.

## Format and repair

1. Check formatting with `workflow repair format --check`; supply a path such as `workflow repair format specs/Login.spec --check` to scope the result to a discovered artifact.
2. Apply formatting with `workflow repair format specs/Login.spec --write`, then run `workflow check`.
3. For a missing/stale `spec.index`, preview `workflow repair index --dry-run`; apply with `workflow repair index` after the preview is appropriate.

Formatting requires exactly one of `--check` and `--write`. `--check` reports needed changes and exits 1; `--write` saves a validated proposal. Indentation defaults to four spaces; `--indent-width 2` selects two. Supported artifacts include `.spec`, `.plan`, `.task`, and fenced Specs in Markdown. It is not a general Markdown formatter. Targeted formatting still analyzes repository candidates, so unrelated invalid files can block it. Preserve formatter-produced trailing whitespace: some is parser data for line continuations.

`repair index` rebuilds sorted discovered `.spec` paths; it does not fix malformed Specs or duplicate IDs. For deletion lifecycle work, inspect `workflow repair cleanup --help` and preview with `--dry-run`; only marked, unreferenced tombstones qualify. For legacy Spec references, inspect `workflow repair migrate spec-refs --help` and preview before applying. Repair index/cleanup/migrate write by default when `--dry-run` is omitted.

## JSON and stdin: use when useful

Append `--json` to an ordinary leaf command when you need to parse results:

```sh
workflow query list task --ready --json
workflow query show @spec.Login --json
```

`workflow --json < request.json` is a different interface: one version-1 typed request per process invocation. For example, a request file can contain:

```json
{
  "version": 1,
  "op": "query.show",
  "root": "/absolute/path/to/repository",
  "input": { "reference": "@task.Example.T1", "why": true }
}
```

The typed protocol returns a versioned response; its wrapper differs from some argv JSON results. Read [docs/workflow-cli.md](../../../docs/workflow-cli.md#output-json-and-typed-stdin-protocol) before using typed requests, `query.batch`, export/import, or unusual fields. `query.batch` is protocol-only and reads one validated snapshot; it is not an argv command or a way to batch mutations. There is no persistent JSON-lines session.

## Quick reference and further detail

| Action | Start with |
| --- | --- |
| Learn one route | `workflow <command> --help` |
| Select another repository | Append `--root /path/to/repository` |
| Diagnose unreadable query state | `workflow check` |
| Change one artifact | `workflow write edit REF --set FIELD=VALUE` |
| Check before formatting | `workflow repair format PATH --check` |

Exit 0 means success, 1 generally means validation/refusal or formatting changes needed, and 2 means invalid command usage. After a failure, read its diagnostic before retrying. Containers such as `write`, `query`, `repair`, and `data` do not perform a default action.

For the full command inventory, obscure flags, data transfer, and protocol details, read [docs/workflow-cli.md](../../../docs/workflow-cli.md). Current leaf help and the command/application schemas are authoritative if prose drifts. The legacy `dist/cli.js` handles single-file Spec operations; this skill teaches the repository-wide `workflow` entry point.
