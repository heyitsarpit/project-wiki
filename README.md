# spec-lang

The `workflow` CLI and VS Code extension for Plan, Task and Spec files: check, query, create and format them in a
repository.

`workflow` validates `.plan`, `.task` and `.spec` artifacts, their references and the derived `workflow/spec.index`.
Mutating commands validate the proposed repository before writing. The [glossary](CONTEXT.md) defines the records.

## Contents

- [Install from this checkout](#install-from-this-checkout)
- [Choose a repository](#choose-a-repository)
- [Quick start](#quick-start)
- [Commands](#commands)
- [Formatting](#formatting)
- [Discovery exclusions](#discovery-exclusions)
- [VS Code extension](#vs-code-extension)
- [Transaction recovery](#transaction-recovery)
- [License](#license)

## Install from this checkout

The CLI package is not published yet. Use Node.js 22.18.0 or newer. The `fs-ext` dependency builds a native addon
during installation, so build tools may be required.

```sh
nub install
nub run prepack            # bundles the CLI into dist/workflow-cli/
node dist/workflow-cli/workflow-cli-bootstrap.mjs --help
node dist/workflow-cli/workflow-cli-bootstrap.mjs --version
```

The package's `bin` is `workflow`, pointing at that bootstrap file. Examples below use `workflow`; from a checkout, run
the bootstrap file with `node` instead, or link it onto your `PATH`.

## Choose a repository

Repository commands use the current directory. Pass `--root DIR` to work on another checkout; `workflow check` also
accepts the path as its positional argument.

```sh
cd /path/to/your/repository
workflow init                                # create the directories, rebuild workflow/spec.index
workflow check                               # validate; reports problems without changing files
workflow check --root ../another-repository
```

`workflow init` creates the workflow directories and rebuilds `workflow/spec.index` without creating any Plans, Tasks
or Specs. The canonical index is `workflow/spec.index`; its entries are relative to the project root, for example
`specs/Account.spec`. `workflow init` or `workflow index` migrates a legacy root `spec.index` in one transaction, and
refuses symlink indexes or a symlink `workflow/` directory.

`workflow check` validates Plans, Tasks, Specs, references, graph rules, formatting and the index.

## Quick start

Create a Spec, read it back, edit it and check the repository. The create command writes the Spec and updates
`workflow/spec.index` as one validated mutation.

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

Plans default to `workflow/plans/ID.plan`. To nest them, pass a path whose filename matches the Plan ID; missing
parent directories are created transactionally. Logical references stay `@plan.ID`.

```sh
workflow create plan --id ID --path workflow/plans/project-1/ID.plan --set title=Title --file goal=goal.md
```

## Commands

Add `--root DIR` to any repository command and `--json` for structured output. Every query validates the repository
before returning results. Run `workflow COMMAND --help` for options and examples.

| Group            | Commands                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Start            | `init`, `check [PATH]`, `lint [PATH]` (`--strict` exits 1 on findings), `status` (`--decisions`)                                    |
| Find and inspect | `list task`, `list epic`, `list spec`, `next`, `show REF` (`--tree`, `--why`, `--notes`), `refs`, `brief @task.EPIC.T1` (`--check`) |
| Create           | `create plan`, `create epic`, `create phase`, `create task`, `create spec`                                                          |
| Change           | `edit REF`, `open @phase.EPIC.P1`, `link`, `unlink`                                                                                 |
| Maintain         | `format [PATH]`, `index`, `cleanup`, `migrate spec-refs`                                                                            |
| Transfer data    | `export`, `import`                                                                                                                  |

```sh
workflow list spec
workflow show @spec.CliGuide
workflow refs @spec.CliGuide        # every link to the Spec
workflow refs --dangling            # links to nothing; exits 1 if any
workflow refs --orphans             # objects nothing links to
workflow status                     # Epics, agent decisions, ready work, dangling links and orphans
workflow brief @task.V3.T16         # what a lead needs for one Task
```

`status` summarizes Epics (in-progress Tasks, loop, latest notes), agent decisions, ready work, dangling links and
orphans. `open` opens every draft Task of a phase. `brief` prints a Task, its phase card, the Specs and Plan items it
links in full, the Epic's constraints whose scope covers its phase, and the notes that link them. An Epic's notes may
live in `workflow/tasks/ID/log.task` beside it ([the log file](docs/workflow-cli.md#the-log-file)).

## Formatting

Formatting supports `.plan`, `.task`, `.spec`, Markdown files with one fenced `spec` block, and GFM tables in ordinary
Markdown files under `workflow/`.

```sh
workflow format specs/CliGuide.spec --check    # check one artifact without changing it
workflow format specs/CliGuide.spec --write    # apply the formatter
workflow format --check                        # all discovered artifacts
workflow format --write
```

The formatter preserves Markdown outside a fenced Spec block, except for GFM tables in ordinary Markdown under
`workflow/`. Fenced code blocks stay unchanged. It does not repair semantic errors.

## Discovery exclusions

Discovery skips these exact directory names at any depth. Watcher events, artifact creation and data import use the
same policy. Similar names such as `build-tools` remain discoverable.

- **Dependencies:** `node_modules`, `.pnpm-store`, `bower_components`, `.yarn/cache`, `.yarn/unplugged`.
- **Outputs:** `build`, `dist`, `out`, `target`, `coverage`, `.nyc_output`, `.next`, `.nuxt`, `.output`,
  `.svelte-kit`, `.angular`.
- **Caches:** `.cache`, `.turbo`, `.parcel-cache`, `.vite`, `.npm`, `.gradle`, `__pycache__`, `.pytest_cache`,
  `.mypy_cache`, `.ruff_cache`.
- **Environments:** `.venv`, `venv`, `.tox`, `.nox`.
- **Version control:** `.git`, `.hg`, `.svn`.
- **Existing:** installed `skills/` under `.agents`, `.claude`, `.cursor` or `.github`; root
  `src/language/generated/` and `test/fixtures/`.

Keep authored artifacts outside these directories. Ordinary source folders, including `codebases/`, remain
discoverable. These are built-in exclusions; `.gitignore` is not used as discovery policy.

## VS Code extension

The local extension in [`vscode/`](vscode/README.md) (version 0.2.0) adds syntax scopes, semantic tokens, navigation,
hovers, formatting and diagnostics for `.spec`, `.plan` and `.task` files. Build it with `nub run vscode:bundle`.

## More help

- [CLI command inventory](docs/workflow-cli.md): every command, plus the JSON and typed stdin interfaces.
- [`specd` JSON-RPC guide](docs/specd-rpc.md): editor and daemon integrations.
- [Glossary](CONTEXT.md): the records and relationships.

## Transaction recovery

File transactions attempt rollback when a commit failure is caught. They recheck target snapshots and do not overwrite
external edits. If rollback conflicts or cannot finish, the operation reports failure and preserves the external
content and any needed backup. Transactions have no journal and are not crash-atomic across multiple paths, so process
termination or power loss can leave partial writes and sibling `.codex-<uuid>.tmp` or `.codex-<uuid>.bak` files. There
is no automatic crash-recovery command.

After an interrupted transaction, stop repository writes until the affected files are coherent. Inspect changed files
and recovery siblings against version control or a known pre-transaction copy. Preserve unexplained or externally
changed content; do not delete recovery files as routine cleanup. Restore only bytes whose origin and contents you have
verified, then validate the repository before resuming writes.

## License

The package manifest is marked `UNLICENSED`. No license grant is currently provided; choose and add a license before
announcing a usable public release.
