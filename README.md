# Workflow CLI

`workflow` is one command-line interface for checking, querying, creating, and
formatting Plan, Task, and Spec artifacts in a repository.

## Run from this checkout

The CLI package is not published yet. Use Node.js 22.18.0 or newer, install the
repository dependencies, and build the CLI:

```sh
nub install
nub run build
node dist/workflow-cli-bootstrap.js --help
node dist/workflow-cli-bootstrap.js --version
```

In the examples below, use `node dist/workflow-cli-bootstrap.js` in place of
`workflow` when running from this checkout. The `fs-ext` dependency builds a
native addon during installation; build tools may be required.

## Choose a repository

Repository commands use the current directory by default. Pass `--root DIR` to
work on another checkout. `workflow check` also accepts the repository path as
its positional argument.

```sh
cd /path/to/your/repository
workflow init
workflow check
workflow check --root ../another-repository
```

The canonical index is `workflow/spec.index`. Its entries stay relative to the project root,
for example `specs/Account.spec`, rather than relative to `workflow/`.
Run `workflow init` or `workflow index` to migrate a legacy root `spec.index`.
Migration rebuilds the canonical index and removes the legacy file in one transaction.
It refuses symlink indexes or a symlink `workflow/` directory.

`workflow init` creates the workflow directories and rebuilds `workflow/spec.index`
without creating any Plans, Tasks, or Specs. The check then validates Plans,
Tasks, Specs, references, graph rules, formatting, and the derived `workflow/spec.index`;
it reports problems without changing files.

## Discovery exclusions

Discovery skips these exact directory names at any depth. Watcher events, artifact creation,
and data import use the same policy. Similar names such as `build-tools` remain discoverable.

- Dependencies: `node_modules`, `.pnpm-store`, `bower_components`, `.yarn/cache`, `.yarn/unplugged`.
- Outputs: `build`, `dist`, `out`, `target`, `coverage`, `.nyc_output`, `.next`, `.nuxt`, `.output`,
  `.svelte-kit`, `.angular`.
- Caches: `.cache`, `.turbo`, `.parcel-cache`, `.vite`, `.npm`, `.gradle`, `__pycache__`,
  `.pytest_cache`, `.mypy_cache`, `.ruff_cache`.
- Environments: `.venv`, `venv`, `.tox`, `.nox`. Version control: `.git`, `.hg`, `.svn`.
- Existing exclusions: installed `skills/` under `.agents`, `.claude`, `.cursor`, or `.github`;
  root `src/language/generated/` and `test/fixtures/`.

Keep authored artifacts outside these directories. Ordinary source folders, including `codebases/`,
remain discoverable. These are built-in exclusions; `.gitignore` is not used as discovery policy.

## Find Specs and their references

```sh
workflow list spec
workflow show @spec.CliGuide
workflow refs @spec.CliGuide
```

Add `--root DIR` to any command to select a different repository. Add `--json`
for structured output. Every query validates the repository before returning
results.

## Create and edit a Spec

Run this inside the target repository. The create command writes the Spec and
updates `workflow/spec.index` as one validated mutation. If the repository has not been
initialized, run `workflow init` first.

```sh
workflow init
mkdir -p specs
workflow create spec \
  --id CliGuide \
  --path specs/CliGuide.spec \
  --set status=proposed \
  --set basis=contract \
  --set location=docs/workflow-cli.md \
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

workflow show @spec.CliGuide
workflow refs @spec.CliGuide
workflow edit @spec.CliGuide --set status=accepted
workflow check
```

Plans default to `workflow/plans/ID.plan`. Use `workflow create plan --id ID
--path workflow/plans/project-1/ID.plan --set title=Title --file goal=goal.md`
to group Plans in nested directories. The filename must match the Plan ID; missing
parent directories are created transactionally. Logical references stay `@plan.ID`.

To create or edit Plans, Epics, phases, and Tasks, see the [command
inventory](docs/workflow-cli.md). Mutating commands validate the proposed
repository before writing.

## Check and apply formatting

Formatting supports `.plan`, `.task`, `.spec`, Markdown files with one fenced
`spec` block, and GFM tables in ordinary Markdown files under `workflow/`.
Check one artifact without changing it, then apply the formatter if needed:

```sh
workflow format specs/CliGuide.spec --check
workflow format specs/CliGuide.spec --write
```

Use `workflow format --check` to check all discovered artifacts or
`workflow format --write` to format them. The formatter preserves Markdown
outside a fenced Spec block, except for GFM tables in ordinary Markdown under
`workflow/`. Fenced code blocks stay unchanged. It does not repair semantic
errors.

## More help

- Run `workflow <command> --help` for command-specific options and examples.
- Read the full [CLI command inventory](docs/workflow-cli.md), including JSON
  and typed stdin interfaces.
- Read the [`specd` JSON-RPC guide](docs/specd-rpc.md) for editor and daemon
  integrations.

## License

The package manifest is marked `UNLICENSED`. No license grant is currently
provided; choose and add a license before announcing a usable public release.

## Transaction recovery

File transactions attempt rollback when a commit failure is caught. They
recheck target snapshots and do not overwrite external edits. If rollback
conflicts or cannot finish, the operation reports failure and preserves the
external content and any needed backup. Transactions have no journal and are
not crash-atomic across multiple paths, so process termination or power loss
can leave partial writes and sibling `.codex-<uuid>.tmp` or
`.codex-<uuid>.bak` files. There is no automatic crash-recovery command.

After an interrupted transaction, stop repository writes until the affected
files are coherent. Inspect changed files and recovery siblings against
version control or a known pre-transaction copy. Preserve unexplained or
externally changed content; do not delete recovery files as routine cleanup.
Restore only bytes whose origin and contents you have verified, then validate
the repository before resuming writes.
