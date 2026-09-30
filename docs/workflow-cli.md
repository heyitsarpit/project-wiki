# Workflow CLI command inventory

This inventory describes the CLI currently implemented in `src/workflow-cli.ts`.
The source and application schemas are authoritative if this page drifts.

## Start here

```sh
npm install --global workflow-spec-cli
workflow --help
workflow --version
```

The package requires Node.js 22.18.0 or newer and builds `fs-ext`'s native
addon during installation. npm 11 global installs must allow that script:
`npm install --global --allow-scripts=fs-ext workflow-spec-cli`. The package has
been verified on macOS arm64; Linux and Windows have not yet been exercised.

The root families are `check`, `write`, `query`, `repair`, and `data`. Repository
commands use the current directory as the root unless a route accepts
`--root <dir>`. `workflow check PATH` is also supported as an alternative to
`workflow check --root PATH`; do not combine the positional path with `--root`.
The installed `workflow` executable is the only public CLI entry point. Human
`--help`/`-h` and `--version`/`-v` use Effect's built-in global actions. Help is
rendered from command metadata and examples through
Effect's [`HelpDoc`](https://effect.website/docs/v4/api/effect/cli/HelpDoc);
`workflow <command> --help` shows each route's details. `--json` is the
application-defined shared output flag, and JSON `--json --help` keeps the
structured help response. Effect's built-in `--completions <bash|zsh|fish|sh>`
prints a shell completion script; `sh` is an alias for Bash output. Repository
routes also accept `--root <dir>` at most once. Running `workflow` with no
arguments displays the top-level help.

For most commands, `--json` selects JSON result output. `data export` without
`--output` is an exception: it prints the raw JSON data envelope to stdout even
without `--json`. A usage error exits 2. Repository validation failures
generally exit 1, and a successful read or write exits 0.

## Shell completions

After installing the package so `workflow` is on `PATH`, generate a static
completion script on stdout from the command tree's declared subcommands, flags,
aliases, arguments, and choices. The script does not inspect workflow repository
data. Effect's [`GlobalFlag`](https://effect.website/docs/v4/api/effect/cli/GlobalFlag)
provides the built-in command-line switch.
Effect documents the built-in [`--completions` global flag](https://effect.website/docs/v4/api/effect/cli/GlobalFlag)
and its [completion script generator](https://effect.website/docs/v4/api/effect/cli/Completions).

### Bash

```sh
mkdir -p ~/.local/share/workflow/completions
workflow --completions bash > ~/.local/share/workflow/completions/workflow.bash
```

Add this line to `~/.bashrc`, then reload it with `source ~/.bashrc`:

```sh
source ~/.local/share/workflow/completions/workflow.bash
```

### Zsh

```sh
mkdir -p ~/.zsh/completions
workflow --completions zsh > ~/.zsh/completions/_workflow
```

Add the following to `~/.zshrc`. Put the `fpath` line before any existing
`compinit` call, then reload the file with `source ~/.zshrc`:

```zsh
fpath=(~/.zsh/completions $fpath)
autoload -Uz compinit && compinit
```

### Fish

```fish
mkdir -p ~/.config/fish/completions
workflow --completions fish > ~/.config/fish/completions/workflow.fish
source ~/.config/fish/completions/workflow.fish
```

Fish auto-loads completion files from this directory; `source` loads it in the
current session.

## Commands

| Command                                                                                                                                                                                                   | Can do                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Cannot do / limits                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflow check [path] [--json] [--root DIR]`                                                                                                                                                             | Validate one repository, including artifact structure, references, graph rules, and `spec.index`; report diagnostics. The optional positional path is an alternative to `--root`.                                                                                                                                                                                                                                                                                                  | Read-only: it does not create an index, format files, or repair diagnostics. Positional path and `--root` cannot be combined. The root must already exist as a real directory.                                                                                                                                                                                                                        |
| `workflow query list task [filters]`                                                                                                                                                                      | List task summaries; filter by `--text`, `--status`, `--epic`, `--phase`, `--assignee`, `--priority`, `--label`, `--ready`, or `--blocked`.                                                                                                                                                                                                                                                                                                                                        | No pagination or explicit sort controls. `--ready` and `--blocked` cannot be combined. Every query first validates the full repository and returns no partial rows for an invalid repository.                                                                                                                                                                                                         |
| `workflow query list epic [--text TEXT] [--status VALUE]`                                                                                                                                                 | List Epic summaries, optionally matching text, status, or Epic ID.                                                                                                                                                                                                                                                                                                                                                                                                                 | Task-only filters (`--phase`, `--assignee`, `--priority`, `--label`, `--ready`, `--blocked`) do not apply. No pagination or explicit sort controls.                                                                                                                                                                                                                                                   |
| `workflow query list spec [--text TEXT] [--status VALUE]`                                                                                                                                                 | List Spec summaries, optionally matching text, status, or Spec ID.                                                                                                                                                                                                                                                                                                                                                                                                                 | No pagination or explicit sort controls. Every query validates the full repository and returns no partial rows for an invalid repository.                                                                                                                                                                                                                                                             |
| `workflow query show REF [--tree\|--why]`                                                                                                                                                                 | Show one Spec by `@spec.ID`, task, phase, or Epic by its qualified reference. `--tree` shows task/Epic hierarchy; task `--why` explains readiness and blockers.                                                                                                                                                                                                                                                                                                                    | One reference per call. `--tree` and `--why` are mutually exclusive; `--why` applies only to tasks.                                                                                                                                                                                                                                                                                                   |
| `workflow query references @spec.ID`                                                                                                                                                                      | Show typed references declared by the Spec and references to its local declarations.                                                                                                                                                                                                                                                                                                                                                                                               | Reads explicit references in Spec structure; it does not search arbitrary prose. Every query validates the full repository and returns no partial rows for an invalid repository.                                                                                                                                                                                                                     |
| `workflow query next [--epic ID]`                                                                                                                                                                         | Return the highest-priority currently ready task, optionally within one Epic; tie-breaking is deterministic.                                                                                                                                                                                                                                                                                                                                                                       | Read-only suggestion, not a claim/lock/queue operation. It returns at most one task and does not record history.                                                                                                                                                                                                                                                                                      |
| `workflow write create plan --id ID --set title=... --file goal=PATH\|-`                                                                                                                                  | Create a Plan at `workflow/plans/ID.plan`; optional `--set status=...`. The whole proposed repository is checked before transactional write.                                                                                                                                                                                                                                                                                                                                       | The argv form exposes only title/status and goal text. It cannot create arbitrary Plan objects or modify an existing Plan. The typed JSON protocol accepts full Plan source.                                                                                                                                                                                                                          |
| `workflow write create epic --id ID --set title=... --set status=... [fields]`                                                                                                                            | Create an Epic file; supports description, `blocked_by`, and `derives_from` through `--set` or description through `--file description=...`. Validates the proposed graph before writing.                                                                                                                                                                                                                                                                                          | Does not edit an existing Epic. `--set description` and `--file description` are exclusive. Repeated `--set` keys are rejected; array-valued relationships must be supplied as one DSL array.                                                                                                                                                                                                         |
| `workflow write create phase --epic ID [--id Pn] --set title=...`                                                                                                                                         | Add a titled phase to an existing Epic; can choose the next unused phase ID automatically.                                                                                                                                                                                                                                                                                                                                                                                         | Only creates a phase with a title; it cannot create tasks in the same operation or edit an existing phase.                                                                                                                                                                                                                                                                                            |
| `workflow write create task --epic ID --phase Pn [--id Tn] --set title=... --set status=... --set priority=... [fields]`                                                                                  | Add a task to an existing phase. Optional `--set` fields: `labels`, `work_type`, `assignee`, `defer_until`, `parent`, `blocked_by`, `derives_from`, `satisfies`. Description and acceptance text can come from `--file`. IDs can be generated.                                                                                                                                                                                                                                     | Cannot create a task comment or tombstone fields in the create operation. The phase and Epic must already exist.                                                                                                                                                                                                                                                                                      |
| `workflow write create spec --id ID --path RELATIVE.spec --set status=... --set basis=... --set location=... [--set derives_from=...] [--set realized_by=...] [--set provides=...] [--file body=PATH\|-]` | Create a Spec; `status`, `basis`, and `location` are required. `derives_from`, `realized_by`, `provides`, and body are optional. Updates `spec.index` in the same validated mutation.                                                                                                                                                                                                                                                                                              | Cannot use absolute paths, traversal, backslashes, protected directories, or an existing target path. It creates only a `.spec` file; fenced Markdown Specs are not create targets.                                                                                                                                                                                                                   |
| `workflow write edit REF [--set FIELD=VALUE] [--file FIELD=PATH\|-]`                                                                                                                                      | Edit Plan fields `title`, `status`, `goal`; Epic `title`, `status`, `description`, `blocked_by`, `derives_from`; phase `title`; task `title`, `status`, `priority`, `assignee`, `labels`, `defer_until`, `description`, `acceptance`, `comment`, `deleted_at`, `deletion_reason`, `cleanup_when_unreferenced`; Spec `status`, `basis`, `location`, `realized_by`, `derives_from`, `provides`. Multiline text can use `--file`; nullable fields can be cleared with an empty value. | Does not edit Spec declaration/body text. It cannot change task relationship fields through the edit route; use `write link`. `work_type` is create-only. Repeated values are limited to declared array fields. A comment needs both its timestamp and body.                                                                                                                                          |
| `workflow write link add SOURCE TARGET --type TYPE` / `workflow write link remove SOURCE TARGET --type TYPE`                                                                                              | Add or remove one `parent`, `blocked-by`, `derives-from`, `satisfies`, or `spec-trace` relationship. Validates endpoints, relation direction, cardinality, and the resulting repository; link removal also runs eligible tombstone cleanup.                                                                                                                                                                                                                                        | One source-target pair per call; the CLI does not accept grouped-reference sugar such as `@plan.Name.{D1,C1}`. Relation kinds have specific endpoint rules: `satisfies` targets an existing Plan outcome; `spec-trace` links a Spec to a task or Plan.                                                                                                                                                |
| `workflow repair format [path] --check [--indent-width 2\|4]`                                                                                                                                             | Check canonical formatting for `.spec`, fenced-Spec Markdown, `.plan`, and `.task` artifacts; exit 1 when changes are needed. Optional path scopes the result to a discovered artifact. Indentation defaults to four spaces; `--indent-width` accepts `2` or `4`.                                                                                                                                                                                                                  | Every field can span multiple lines. Values wrap at 100 columns with indentation-aligned continuation lines and no visible trailing backslash marker. Blank lines preserve paragraph breaks, and authored hard line breaks remain. This is not a general Markdown formatter. It analyzes repository candidates before path selection, so unrelated invalid candidates may block a targeted operation. |
| `workflow repair format [path] --write [--indent-width 2\|4]`                                                                                                                                             | Format supported artifacts, validate the proposed repository, and transactionally write changed files with the selected indentation width.                                                                                                                                                                                                                                                                                                                                         | Requires exactly one of `--check` or `--write`. It does not bypass validation or follow symlink targets.                                                                                                                                                                                                                                                                                              |
| `workflow repair index [--dry-run]`                                                                                                                                                                       | Rebuild sorted `spec.index` entries from discovered `.spec` files; dry-run previews.                                                                                                                                                                                                                                                                                                                                                                                               | Does not repair malformed Specs or duplicate Spec IDs. Refuses a non-regular/symlink index and leaves the repository unchanged on validation failure.                                                                                                                                                                                                                                                 |
| `workflow repair cleanup [--dry-run]`                                                                                                                                                                     | Remove tombstone tasks marked `cleanup_when_unreferenced` after confirming no incoming references remain; dry-run previews.                                                                                                                                                                                                                                                                                                                                                        | Does not delete unmarked or still-referenced tombstones. Invalid graph/reference state prevents writes.                                                                                                                                                                                                                                                                                               |
| `workflow repair migrate spec-refs [--dry-run]`                                                                                                                                                           | Migrate unambiguous legacy Spec references in `.spec` and fenced-Spec Markdown; default mode writes the validated proposal transactionally.                                                                                                                                                                                                                                                                                                                                        | Does not migrate `.plan` or `.task`. Ambiguous/unmapped references (including legacy `implements`/`depends`) or invalid repository state refuse the write.                                                                                                                                                                                                                                            |
| `workflow data export [--output FILE]`                                                                                                                                                                    | Export validated `.spec`, `workflow/plans/*.plan`, and `workflow/tasks/*.task` content as a version-1 JSON envelope. Without `--output`, print the raw envelope to stdout regardless of `--json`. With `--output`, write the envelope to the file and print a status result (human or `--json`).                                                                                                                                                                                   | Does not export `spec.index`, Markdown-wrapped Specs, or unrelated repository files. Invalid workflow artifacts block export; a missing/stale index alone does not.                                                                                                                                                                                                                                   |
| `workflow data import [--dry-run]`                                                                                                                                                                        | Read a version-1 JSON envelope from stdin, preview or create supported artifact files, validate the proposed repository, and regenerate `spec.index`.                                                                                                                                                                                                                                                                                                                              | No input file flag, overwrite, or delete mode. Paths must be safe supported artifact paths. Existing differing content and conflicting duplicate paths are refused without partial writes.                                                                                                                                                                                                            |

`write`, `query`, `repair`, and `data` without a leaf action are help/usage
containers; they do not perform a default operation. The `repair format`
command requires an explicit mode.

## Common workflows

Run commands from the repository root or pass `--root DIR`:

```sh
workflow check
workflow query list spec --root ./another-repository
workflow query show @spec.CliGuide
workflow query references @spec.CliGuide
workflow repair format --check
workflow repair format --write
```

Create a Spec with its body supplied on standard input, then inspect it:

```sh
workflow repair index
mkdir -p specs
workflow write create spec --id CliGuide --path specs/CliGuide.spec \
  --set status=proposed --set basis=contract --set location=docs/cli.md \
  --file body=- <<'SPEC'
requirements
    R1
        source CLI package contract.
        must Expose one installed workflow command.
coverage
    @R1
        enforced_by package metadata
        proven_by [@T1]
tests
    T1 Installs the package in a clean consumer.
SPEC
workflow write edit @spec.CliGuide --set status=accepted
```

The Spec create operation updates `spec.index` with the artifact. The edit
operation changes metadata; editing declarations and body text is done in the
Spec file itself.

Formatter continuations carry parser cues without a visible marker. Trailing separator
whitespace before a same-indent continuation marks a soft word wrap and is preserved as
parser data. An exactly 100-column line followed by a continuation indented one column
deeper marks a hard token split; that one-column-deeper layout is reserved for token
splits. Use a same-indent uncued continuation for an authored hard line break. Blank
lines preserve paragraphs. Trailing spaces are intentional parser data and must survive
whitespace cleanup.

## Output JSON and typed stdin protocol

These are two separate interfaces:

1. `workflow query ... --json` (and other leaf commands with `--json`) runs the
   selected argv command and emits that command's JSON result.
2. `workflow --json < request.json` reads one version-1 typed request from
   stdin and emits one versioned response. For example:

   ```sh
   workflow --json < request.json
   ```

The protocol operations are `check`; `query.list`, `query.show`,
`query.references`, `query.next`, `query.batch`;
`repair.format`, `repair.index`, `repair.cleanup`, `repair.migrate.spec-refs`;
`data.export`, `data.import`; `write.create.plan`, `.epic`, `.phase`, `.task`,
`.spec`; `write.edit.plan`, `.epic`, `.phase`, `.task`, `.spec`; and
`write.link`. Requests carry
`version: 1`, an operation name, a root path, operation-specific input, and an
optional `requestId`. Schema failures are rejected before repository work.

`query.batch` is protocol-only; there is no argv subcommand. It accepts a list
of `query.list`, `query.show`, or `query.next` requests for the same root and
runs them against one fresh, validated repository snapshot. Results remain in
input order and retain each query's response shape and request ID. It is
read-only and cannot batch writes, repairs, or data operations. An empty batch
returns `results: []` without reading the repository.

The protocol is one JSON request per process invocation, not a JSON-lines
session. CLI controls such as `--help` and `--version` are argv-only; they are
not protocol operations.
`data export --output` is also argv-only; the protocol export writes the
envelope in its response. Human-readable output is not part of the typed
protocol. Argv and protocol use the same application service, but their JSON
response wrappers are not identical for every leaf command.

## Implementation boundary

`workflow` is the package's only public executable. The older single-file Spec
dispatcher in `src/cli.ts` remains an internal compatibility and test surface;
it is not installed as a second command or documented as an end-user workflow.

## Source and behavioral evidence

- Command tree and shared flags: `src/workflow-cli.ts`,
  `src/workflow-cli/context.ts`.
- Route capabilities: `src/workflow-cli/commands/`.
- Typed request/result schemas and dispatch: `src/workflow-application.ts`.
- CLI behavior and protocol tests: `src/test/workflow-cli.test.ts`,
  `src/test/workflow-*-cli.test.ts`, `src/test/workflow-*-protocol.test.ts`.
- Legacy single-file tests: `src/test/cli.test.ts`.
