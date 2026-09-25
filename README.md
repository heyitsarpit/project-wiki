# Code Spec parser

Requires Node 22.18+ and `nub` 0.7.5. Install once with `nub install`; build with
`nub run build` and run all tests with `nub run test`.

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
nub --node dist/cli.js format --check test/fixtures/actor-lifecycle.expected.spec
nub run test  # includes format(format(input)) === format(input) for all fixture shapes

# Explicitly write canonical output. Markdown outside the Spec fence is retained.
nub --node dist/cli.js format --write "/Users/arpit/Developer/flow-state/.agents/skills/code-spec/references/example.md"
```

`format --write` uses an atomic replacement and refuses symbolic links. Formatting
preserves prose and declaration order; it does not reflow prose or repair semantic
errors.
