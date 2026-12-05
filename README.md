# project-wiki

The `wk` CLI and VS Code extension for a project's wiki of Plans, Tasks and Specs: check, query, create and format
them in a repository.

`wk` validates `.plan`, `.task` and `.spec` artifacts, their references.
Mutating commands validate the proposed repository before writing. The [glossary](CONTEXT.md) defines the records.

## Use it with skill-suites

project-wiki is meant to run with the Workflow suite in
[skill-suites](https://github.com/heyitsarpit/skill-suites), mainly its `collaboration` and `build-a-loop` skills:
they tell agents how to write Plans, run Epics as loops, and record decisions, and `wk` checks the result.
[mesa-harness](https://github.com/heyitsarpit/mesa-harness) installs both and shows how to use them.

It also works alone, with some changes on your side. `wk init`, `wk check` and the query and edit commands need no
skills. Without the suite, leave `skills` out of `wiki/config.json`, don't write `skill:` links or Epic `skill`
pins, and write your own agent instructions for how records are kept.

## Contents

- [Use it with skill-suites](#use-it-with-skill-suites)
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

The CLI package is not published yet; build it from a clone. Use Node.js 22.18.0 or newer and the
[nub](https://nubjs.com/docs) toolchain at the pinned version 0.7.5. The `fs-ext` dependency builds a native addon
during installation, so build tools may be required.

```sh
curl -fsSL https://nubjs.com/install.sh | bash -s 0.7.5   # if nub is not installed
git clone https://github.com/heyitsarpit/project-wiki.git
cd project-wiki
nub install --frozen-lockfile
nub run prepack            # bundles the CLI into dist/workflow-cli/
npm install -g .           # links `wk` onto your PATH, pointing at this checkout
wk --version
```

The package's `bin` is `wk`, pointing at `dist/workflow-cli/workflow-cli-bootstrap.mjs`. To update, `git pull` and
run `nub run prepack` again. To skip the global link, run the bootstrap file with `node` instead.

## Choose a repository

Repository commands use the current directory. Pass `--root DIR` to work on another checkout; `wk check` also
accepts the path as its positional argument.

```sh
cd /path/to/your/repository
wk init                                # create the records directories
wk check                               # validate; reports problems without changing files
wk check --root ../another-repository
```

`wk init [--dir NAME]` creates the workflow directories (the records folder is `wiki` unless `wk.config.json` at the repository root sets `{"dir": "NAME"}`; `--dir` writes that file) without creating any Plans, Tasks
or Specs. Specs live under `wiki/specs/` and only the records folder is ever read, so there is no index to maintain and no scan of the rest of the project. `wk init` refuses a symlink records directory.

`wk check` validates Plans, Tasks, Specs, references, graph rules and formatting.

## Quick start

Create a Spec, read it back, edit it and check the repository. The create command writes the Spec as one validated mutation.

```sh
wk init
mkdir -p specs
wk create spec \
  --id CliGuide \
  --path wiki/specs/CliGuide.spec \
  --set status=proposed \
  --set basis=contract \
  --set location=docs/workflow-cli.md \
  --file body=- <<'SPEC'
requirements
    R1
        source CLI package contract.
        must Expose one installed workflow command.
coverage
    @R1   enforced_by package metadata   proven_by [@T1]
tests
    T1 Installs the package in a clean consumer.
SPEC

wk show @spec.CliGuide
wk refs @spec.CliGuide
wk edit @spec.CliGuide --set status=accepted
wk check
```

Plans default to `wiki/plans/ID.plan`. To nest them, pass a path whose filename matches the Plan ID; missing
parent directories are created transactionally. Logical references stay `@plan.ID`.

```sh
wk create plan --id ID --path wiki/plans/project-1/ID.plan --set title=Title --file goal=goal.md
```

## Commands

Add `--root DIR` to any repository command and `--json` for structured output. Every query validates the repository
before returning results. Run `wk COMMAND --help` for options and examples.

| Group            | Commands                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Start            | `init`, `check [PATH]`, `lint [PATH]` (`--strict` exits 1 on findings), `status` (`--decisions`)                                    |
| Find and inspect | `list task`, `list epic`, `list spec`, `next`, `show REF` (`--tree`, `--why`, `--notes`), `refs`, `brief @task.EPIC.T1` (`--check`) |
| Create           | `create plan`, `create epic`, `create phase`, `create task`, `create spec`                                                          |
| Change           | `edit REF`, `open @phase.EPIC.P1`, `link`, `unlink`                                                                                 |
| Maintain         | `format [PATH]`, `cleanup`, `migrate spec-refs`                                                                                     |
| Transfer data    | `export`, `import`                                                                                                                  |

```sh
wk list spec
wk show @spec.CliGuide
wk refs @spec.CliGuide        # every link to the Spec
wk refs --dangling            # links to nothing; exits 1 if any
wk refs --orphans             # objects nothing links to
wk status                     # Epics, agent decisions, ready work, dangling links and orphans
wk agenda                     # what needs a judge, one line per record; @ID or --full for the items
wk brief @task.V3.T16         # what a lead needs for one Task
```

`status` summarizes Epics (in-progress Tasks, loop, latest notes), agent decisions, ready work, dangling links and
orphans. `open` opens every draft Task of a phase. `brief` prints a Task's phase card and the Task, one line per Spec or Plan item it
links (open one with `wk show @spec.ID.R1`), the Epic's constraints whose scope covers its phase, and one line per note
that links them. An Epic's notes may
live in `wiki/tasks/ID/ID.log` beside it, or still in `log.task` ([the `.log` file](docs/workflow-cli.md#the-log-file)); `wk log add|show|migrate` works on them.

## Formatting

Formatting supports `.plan`, `.task`, `.spec`, Markdown files with one fenced `spec` block, and GFM tables in ordinary
Markdown files under `workflow/`.

```sh
wk format wiki/specs/CliGuide.spec --check    # check one artifact without changing it
wk format wiki/specs/CliGuide.spec --write    # apply the formatter
wk format --check                        # all discovered artifacts
wk format --write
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

The local extension in [`vscode/`](vscode/README.md) (version 0.4.2) adds syntax scopes, semantic tokens, navigation,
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

MIT; see [LICENSE](LICENSE).
