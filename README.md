# Workflow CLI

`workflow` is one command-line interface for checking, querying, creating, and
formatting Plan, Task, and Spec artifacts in a repository.

## Install

Requires Node.js 22.18.0 or newer.
The `fs-ext` dependency builds a native addon during installation. Build tools
may be required; this package has been verified on macOS arm64, while Linux and
Windows have not yet been exercised.

```sh
npm install --global workflow-spec-cli
workflow --help
workflow --version
```

With npm 11, use this command instead so the native `fs-ext` install script is
allowed:

```sh
npm install --global --allow-scripts=fs-ext workflow-spec-cli
```

## Choose a repository

Repository commands use the current directory by default. Pass `--root DIR` to
work on another checkout. `workflow check` also accepts the repository path as
its positional argument.

```sh
cd /path/to/your/repository
workflow check
workflow check --root ../another-repository
```

The check validates Plans, Tasks, Specs, references, graph rules, formatting,
and the derived `spec.index`. It reports problems without changing files.

## Find Specs and their references

```sh
workflow query list spec
workflow query show @spec.CliGuide
workflow query references @spec.CliGuide
```

Add `--root DIR` to any command to select a different repository. Add `--json`
for structured output. Every query validates the repository before returning
results.

## Create and edit a Spec

Run this inside the target repository. The create command writes the Spec and
updates `spec.index` as one validated mutation. For an empty repository with
no `spec.index`, create the empty index first with `workflow repair index`.

```sh
workflow repair index
mkdir -p specs
workflow write create spec \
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

workflow query show @spec.CliGuide
workflow query references @spec.CliGuide
workflow write edit @spec.CliGuide --set status=accepted
workflow check
```

To create or edit Plans, Epics, phases, and Tasks, see the [command
inventory](docs/workflow-cli.md). Mutating commands validate the proposed
repository before writing.

## Check and apply formatting

Formatting supports `.plan`, `.task`, `.spec`, and Markdown files with one
fenced `spec` block. Check one artifact without changing it, then apply the
formatter if needed:

```sh
workflow repair format specs/CliGuide.spec --check
workflow repair format specs/CliGuide.spec --write
```

Use `workflow repair format --check` to check all discovered artifacts or
`workflow repair format --write` to format them. The formatter preserves
Markdown outside a fenced Spec block. It does not repair semantic errors.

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
