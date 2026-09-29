# Code Spec parser

Requires Node 22.18+ and `nub` 0.7.5. Install once with `nub install`; build with
`nub run build` and run all tests with `nub run test`.

The repository-native Plan/Task/Spec workflow commands are documented in the
[workflow CLI inventory](docs/workflow-cli.md), including each route's
capabilities, limits, JSON output, and typed stdin protocol.

The persistent local `specd` workspace daemon is documented in the
[JSON-RPC transport guide](docs/specd-rpc.md).

Commands accept a raw `.spec` file or a Markdown file with exactly one fenced
`spec` block. Markdown text outside that block is preserved byte-for-byte.

```sh
nub run build

# Parse the fenced Spec and print its typed model.
nub --node dist/cli.js parse "/Users/arpit/Developer/flow-state/.agents/skills/code-spec/references/example.md"

# Validate syntax, links, coverage, and structural constraints.
nub --node dist/cli.js check "/Users/arpit/Developer/flow-state/.agents/skills/code-spec/references/example.md"

# Preview canonical output on stdout; this does not modify the source file.
nub --node dist/cli.js format "/Users/arpit/Developer/flow-state/.agents/skills/code-spec/references/example.md"

# Byte check: exit 0 only when the file already equals formatter output.
nub --node dist/cli.js format --check "/Users/arpit/Developer/flow-state/.agents/skills/code-spec/references/example.md"

# Byte/idempotence check: the checked-in canonical golden is unchanged by formatting.
nub --node dist/cli.js format --check test/fixtures/expected/actor-lifecycle.spec
nub run test  # includes format(format(input)) === format(input) for all fixture shapes

# Explicitly write canonical output. Markdown outside the Spec fence is retained.
nub --node dist/cli.js format --write "/Users/arpit/Developer/flow-state/.agents/skills/code-spec/references/example.md"
```

When formatted output differs, `format --write` acquires the repository lock before
reading the file, then uses `applyFileTransaction` with the source bytes as its expected
snapshot. It refuses symbolic links. Formatting preserves prose semantics, authored hard
line breaks, blank lines, and declaration order. Every field can span multiple lines;
formatted lines wrap at 100 columns with indentation-aligned continuations and no visible
trailing backslash marker. Blank lines preserve paragraph breaks. Indentation defaults to
four spaces; `--indent-width` accepts `2` or `4`. Formatting does not repair semantic
errors.

Continuation cues distinguish wrapping from authored line breaks: trailing separator
whitespace before a same-indent continuation marks a soft word wrap and is preserved as
parser data. An exactly 100-column line followed by a continuation indented one column
deeper marks a hard token split; that one-column-deeper layout is reserved for token
splits. Use a same-indent uncued continuation for an authored hard line break. Blank lines
preserve paragraphs. Trailing spaces are intentional parser data and must survive
whitespace cleanup.

## Transaction recovery

File transactions attempt best-effort rollback when a commit failure is caught. They
recheck target snapshots and do not overwrite external edits. If rollback conflicts or
cannot finish, the operation reports failure and preserves the external content and any
needed backup. Dry runs and transactions with no changed bytes do not write.

Transactions have no journal and are not crash-atomic across multiple paths. Process
termination or power loss can leave a partial update, with sibling stage files named
`<target>.codex-<uuid>.tmp` or backup files named `<target>.codex-<uuid>.bak`. There is
no automatic crash-recovery command.

After an interrupted transaction:

1. Stop repository writes until the affected files are coherent.
2. Inspect each affected target and its `<target>.codex-*.tmp` and
   `<target>.codex-*.bak` siblings against version control or a known pre-transaction
   copy. Preserve unexplained or externally changed content; do not delete recovery
   files as routine cleanup.
3. Restore a target only from bytes whose origin and contents you have verified, then
   validate the repository before resuming writes.
