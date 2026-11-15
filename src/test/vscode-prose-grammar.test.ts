import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { IGrammar, StateStack } from "vscode-textmate";

import {
  embeddedLanguages,
  workflowGrammar,
  workflowLogGrammar,
} from "../vscode/workflow-grammar.js";

const require = createRequire(import.meta.url);
const { parseRawGrammar, Registry } =
  require("vscode-textmate") as typeof import("vscode-textmate");
const oniguruma =
  require("vscode-oniguruma") as typeof import("vscode-oniguruma");

const root = new URL("../../", import.meta.url);
const grammarPath = fileURLToPath(
  new URL("vscode/syntaxes/workflow.tmLanguage.json", root),
);
const fixtures = [
  "Sample.plan",
  "epic.task",
  "P1.task",
  "Sample.spec",
] as const;
const update = process.env.UPDATE_GRAMMAR_SNAPSHOTS === "1";

interface Token {
  readonly text: string;
  readonly scopes: readonly string[];
}

let grammarPromise: Promise<IGrammar> | undefined;
function loadGrammar(): Promise<IGrammar> {
  grammarPromise ??= (async () => {
    const wasm = await readFile(
      fileURLToPath(
        new URL("node_modules/vscode-oniguruma/release/onig.wasm", root),
      ),
    );
    await oniguruma.loadWASM(
      wasm.buffer.slice(
        wasm.byteOffset,
        wasm.byteOffset + wasm.byteLength,
      ) as ArrayBuffer,
    );
    const text = await readFile(grammarPath, "utf8");
    const registry = new Registry({
      onigLib: Promise.resolve({
        createOnigScanner: oniguruma.createOnigScanner,
        createOnigString: oniguruma.createOnigString,
      }),
      // Fence languages get an empty stand-in grammar, so the snapshot shows the embedding, not another grammar.
      loadGrammar: async (scopeName) =>
        scopeName === "source.workflow-artifact"
          ? parseRawGrammar(text, grammarPath)
          : parseRawGrammar(
              JSON.stringify({ scopeName, patterns: [] }),
              `${scopeName}.json`,
            ),
    });
    const grammar = await registry.loadGrammar("source.workflow-artifact");
    assert.ok(grammar);
    return grammar;
  })();
  return grammarPromise;
}

async function tokenize(source: string): Promise<Token[][]> {
  const grammar = await loadGrammar();
  let state: StateStack | null = null;
  return source.split("\n").map((line) => {
    const result = grammar.tokenizeLine(line, state);
    state = result.ruleStack;
    return result.tokens.map(({ startIndex, endIndex, scopes }) => ({
      text: line.slice(startIndex, endIndex),
      scopes: scopes.slice(1),
    }));
  });
}

function snapshot(source: string, lines: Token[][]): string {
  return source
    .split("\n")
    .flatMap((line, index) => [
      `${index + 1} | ${line}`,
      ...(lines[index] ?? []).map(
        ({ text, scopes }) => `    ${JSON.stringify(text)} ${scopes.join(" ")}`,
      ),
    ])
    .join("\n");
}

/** The scopes of every token overlapping `text` at or after `line` on the first line containing `line`. */
async function scopesOf(
  source: string,
  line: string,
  text = line,
): Promise<string[][]> {
  const lines = source.split("\n");
  const exact = lines.indexOf(line);
  const index =
    exact >= 0
      ? exact
      : lines.findIndex((candidate) => candidate.includes(line));
  assert.notEqual(index, -1, `source has a line with ${line}`);
  const tokens = (await tokenize(source))[index]!;
  const start = lines[index]!.indexOf(
    text,
    Math.max(0, lines[index]!.indexOf(line)),
  );
  assert.notEqual(start, -1, `${line} contains ${text}`);
  const end = start + text.length;
  let offset = 0;
  const covering: string[][] = [];
  for (const token of tokens) {
    const tokenEnd = offset + token.text.length;
    if (tokenEnd > start && offset < end) covering.push([...token.scopes]);
    offset = tokenEnd;
  }
  return covering;
}

const every = (scopes: string[][], scope: string) =>
  scopes.length > 0 &&
  scopes.every((stack) => stack.some((name) => name.startsWith(scope)));
const none = (scopes: string[][], scope: string) =>
  scopes.every((stack) => !stack.some((name) => name.startsWith(scope)));

test("the checked-in grammar and manifest are generated from workflow-grammar.ts", async () => {
  assert.deepEqual(
    JSON.parse(await readFile(grammarPath, "utf8")),
    workflowGrammar(),
  );
  const manifest = JSON.parse(
    await readFile(new URL("vscode/package.json", root), "utf8"),
  ) as {
    contributes: { grammars: { embeddedLanguages: Record<string, string> }[] };
  };
  for (const grammar of manifest.contributes.grammars)
    assert.deepEqual(grammar.embeddedLanguages, embeddedLanguages());
  const text = await readFile(grammarPath, "utf8");
  assert.ok(
    !text.includes("text.html.markdown#"),
    "Markdown constructs have one set of rules, none borrowed from the Markdown grammar",
  );
  assert.ok(
    !/indented_code|raw_block/.test(text),
    "prose has no indented code rule",
  );
});

test("the checked-in log grammar is generated, and .log is registered only for workflow logs", async () => {
  assert.deepEqual(
    JSON.parse(
      await readFile(
        new URL("vscode/syntaxes/workflow-log.tmLanguage.json", root),
        "utf8",
      ),
    ),
    workflowLogGrammar(),
  );
  const manifest = JSON.parse(
    await readFile(new URL("vscode/package.json", root), "utf8"),
  ) as {
    version: string;
    contributes: {
      languages: {
        id: string;
        extensions?: string[];
        filenamePatterns?: string[];
        firstLine?: string;
      }[];
    };
    activationEvents: string[];
  };
  assert.equal(manifest.version, "0.3.1");
  const log = manifest.contributes.languages.find(
    ({ id }) => id === "code-log",
  )!;
  assert.equal(log.extensions, undefined, "no claim on every *.log file");
  assert.ok(log.filenamePatterns!.every((pattern) => /wiki\//.test(pattern)));
  assert.match("log V3", new RegExp(log.firstLine!));
  assert.doesNotMatch("2026-11-15 12:00 started", new RegExp(log.firstLine!));
  assert.ok(manifest.activationEvents.includes("onLanguage:code-log"));
});

for (const fixture of fixtures) {
  test(`prose scopes in ${fixture} match the snapshot`, async () => {
    const source = await readFile(
      new URL(`test/fixtures/vscode/input/prose/${fixture}`, root),
      "utf8",
    );
    const lines = await tokenize(source);
    for (const [index, tokens] of lines.entries())
      for (const { text, scopes } of tokens) {
        const markup = scopes.filter((scope) => scope.startsWith("markup."));
        assert.equal(
          new Set(markup).size,
          markup.length,
          `${fixture}:${index + 1} ${JSON.stringify(text)} is scoped once per construct: ${scopes.join(" ")}`,
        );
      }
    const expectedUrl = new URL(
      `test/fixtures/vscode/expected/prose/${fixture}.scopes`,
      root,
    );
    const actual = `${snapshot(source, lines)}\n`;
    if (update) await writeFile(expectedUrl, actual);
    assert.equal(actual, await readFile(expectedUrl, "utf8"));
  });
}

test("Markdown block constructs scope prose under every field", async () => {
  const plan = await readFile(
    new URL("test/fixtures/vscode/input/prose/Sample.plan", root),
    "utf8",
  );
  assert.ok(
    every(
      await scopesOf(plan, "# Goal heading", "Goal heading"),
      "markup.heading.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "# Goal heading", "@plan.Sample.O1"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "- First bullet", "-"),
      "punctuation.definition.list.begin.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "a deeper line inside", "skill:to-spec#rules"),
      "meta.link.skill.workflow",
    ),
  );
  assert.ok(
    none(
      await scopesOf(plan, "a deeper line inside", "a deeper line"),
      "markup.raw",
    ),
    "a deeper prose line is never an indented code block",
  );
  assert.ok(
    every(
      await scopesOf(plan, "1. Numbered", "1."),
      "markup.list.numbered.markdown",
    ),
  );
  assert.ok(
    every(await scopesOf(plan, "> A quoted", "@D1"), "markup.quote.markdown"),
  );
  assert.ok(
    every(
      await scopesOf(plan, "> A quoted", "@D1"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "| Field |", "Field"),
      "markup.heading.table.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "| :--- |", ":---"),
      "punctuation.separator.table.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "| `run` |", "@V1"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "| `run` |", "|"),
      "punctuation.definition.table.markdown",
    ),
  );
  assert.ok(
    every(await scopesOf(plan, "    ---", "---"), "meta.separator.markdown"),
  );
  assert.ok(
    every(
      await scopesOf(plan, "~~gone~~", "gone"),
      "markup.strikethrough.markdown",
    ),
  );
  assert.ok(
    every(await scopesOf(plan, "__strong__", "strong"), "markup.bold.markdown"),
  );
  assert.ok(
    every(await scopesOf(plan, "_under_", "under"), "markup.italic.markdown"),
  );
  assert.ok(
    every(
      await scopesOf(plan, "[Markdown link]", "https://example.com/docs"),
      "markup.underline.link.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(
        plan,
        "<https://example.com/auto>",
        "https://example.com/auto",
      ),
      "markup.underline.link.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "nub run test @V1", "nub run test @V1"),
      "meta.embedded.block.shellscript",
    ),
  );
  assert.ok(
    none(
      await scopesOf(plan, "nub run test @V1", "@V1"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    none(
      await scopesOf(plan, "nub run test @V1", "code:src/a.ts"),
      "meta.link.code.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "After the fence", "bold"),
      "markup.bold.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "O1  Outcome", "O1"),
      "entity.name.identifier.workflow",
    ),
  );
  assert.ok(
    every(await scopesOf(plan, "O1  Outcome", "bold"), "markup.bold.markdown"),
  );
  assert.ok(
    every(
      await scopesOf(plan, "title   Prose", "highlighting"),
      "markup.bold.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "code:src/a.ts:12", ":12"),
      "meta.link.code.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(plan, "code:src/a.ts:12", "12"),
      "constant.numeric.line.workflow",
    ),
  );

  const spec = await readFile(
    new URL("test/fixtures/vscode/input/prose/Sample.spec", root),
    "utf8",
  );
  assert.ok(
    every(await scopesOf(spec, "basis", "bold"), "markup.bold.markdown"),
  );
  assert.ok(
    every(
      await scopesOf(spec, "and a continuation", "@plan.Sample.O1"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(spec, "Exactly *one*", "one"),
      "markup.italic.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(spec, "and skill:to-spec#rules.", "rules"),
      "entity.name.section.heading.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(spec, '{ "link"', '"@R1"'),
      "meta.embedded.block.json",
    ),
  );
  assert.ok(
    none(
      await scopesOf(spec, '{ "link"', "@R1"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(spec, "- after the fence", "@R1"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(spec, "- after the fence", "-"),
      "markup.list.unnumbered.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(spec, "with `@R1` in code", "`@R1`"),
      "markup.inline.raw.string.markdown",
    ),
  );
  assert.ok(
    none(
      await scopesOf(spec, "with `@R1` in code", "@R1"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(spec, "    T1  one leaf", "T1"),
      "entity.name.identifier.workflow",
    ),
  );
});

test("workflow links take precedence over Markdown and follow the CLI's boundaries", async () => {
  const epic = await readFile(
    new URL("test/fixtures/vscode/input/prose/epic.task", root),
    "utf8",
  );
  const bold = await scopesOf(
    epic,
    "**see @task.Sample.T4**",
    "@task.Sample.T4",
  );
  assert.ok(
    every(bold, "markup.bold.markdown") &&
      every(bold, "variable.other.reference.workflow"),
  );
  assert.equal(bold.length, 1, "the link is one token inside bold");
  const italic = await scopesOf(epic, "and *@T4* and", "@T4");
  assert.ok(
    every(italic, "markup.italic.markdown") &&
      every(italic, "variable.other.reference.workflow"),
  );
  assert.ok(
    every(
      await scopesOf(epic, "and *@T4* and", "*@T4*"),
      "markup.italic.markdown",
    ),
  );

  const underscore = await scopesOf(epic, "_code:a_b.ts_", "code:a_b.ts");
  assert.ok(every(underscore, "markup.italic.markdown"));
  assert.ok(
    none(underscore, "meta.link.code.workflow"),
    "a code: token right after _ is not a link (the CLI needs a non-word character before it)",
  );
  const starred = await scopesOf(epic, "*code:a_b.ts* and", "code:a_b.ts");
  assert.ok(
    every(starred, "meta.link.code.workflow") &&
      every(starred, "markup.italic.markdown"),
  );
  assert.ok(
    none(
      await scopesOf(epic, "*code:a_b.ts* and", "a_b"),
      "punctuation.definition.italic",
    ),
    "an underscore inside a link path never opens or closes emphasis",
  );
  assert.ok(
    none(
      await scopesOf(epic, "`code:x.ts` stays", "code:x.ts"),
      "meta.link.code.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "`code:x.ts` stays", "code:x.ts"),
      "markup.inline.raw.string.markdown",
    ),
  );

  const skillTarget = await scopesOf(
    epic,
    "[the spec](skill:to-spec#rules)",
    "skill:to-spec#rules",
  );
  assert.ok(
    every(skillTarget, "markup.underline.link.markdown") &&
      every(skillTarget, "meta.link.skill.workflow"),
  );
  assert.ok(
    every(
      await scopesOf(epic, "[the spec](skill:", "to-spec"),
      "entity.name.type.skill.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "[the spec](skill:", "the spec"),
      "string.other.link.title.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "[record](@task", "@task.Sample.T4"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "[file](code:src/a.ts:3)", "3"),
      "constant.numeric.line.workflow",
    ),
  );

  const lineStart = await scopesOf(
    epic,
    "@task.Sample.T4 at line start",
    "@task.Sample.T4 at line start",
  );
  assert.ok(
    none(lineStart, "markup.list") && none(lineStart, "markup.heading"),
  );
  assert.ok(
    every(
      await scopesOf(epic, "@task.Sample.T4 at line start", "@task.Sample.T4"),
      "variable.other.reference.workflow",
    ),
  );
  const codeStart = await scopesOf(epic, "code:src/a.ts#symbol at line start");
  assert.ok(
    none(codeStart, "markup.heading") && none(codeStart, "markup.list"),
  );
  assert.ok(
    every(
      await scopesOf(epic, "code:src/a.ts#symbol at", "symbol"),
      "entity.name.function.symbol.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "code:src/a.ts#symbol at", "#"),
      "punctuation.definition.anchor.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "skill:to-loop#rules too", "skill:to-loop#rules"),
      "meta.link.skill.workflow",
    ),
  );

  assert.ok(
    none(
      await scopesOf(epic, "Mail me@example.com", "@example"),
      "variable.other.reference.workflow",
    ),
  );
  const url = await scopesOf(
    epic,
    "https://example.com/code:x",
    "https://example.com/code:x",
  );
  assert.ok(
    every(url, "markup.underline.link.markdown") &&
      none(url, "meta.link.code.workflow"),
  );
  assert.ok(
    none(
      await scopesOf(epic, "and \\@T4 are", "T4"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    none(
      await scopesOf(epic, "nor is see#heading", "see#heading"),
      "markup.heading",
    ),
  );

  const heading = "## Heading with code:src/a.ts#run";
  assert.ok(
    every(
      await scopesOf(epic, heading, "Heading with"),
      "markup.heading.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, heading, "code:src/a.ts#run"),
      "meta.link.code.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, heading, "skill:to-spec#rules"),
      "meta.link.skill.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "- list item @task", "@task.Sample.T4"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "> quote with code:", "code:src/a.ts:3"),
      "meta.link.code.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "| one | skill:", "skill:to-spec#rules"),
      "meta.link.skill.workflow",
    ),
  );
});

test("record structure keeps its workflow scopes around Markdown prose", async () => {
  const epic = await readFile(
    new URL("test/fixtures/vscode/input/prose/epic.task", root),
    "utf8",
  );
  assert.ok(
    every(
      await scopesOf(epic, "skill        workflow@1c49650", "skill"),
      "string.unquoted.attribute.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "workflow@1c49650", "workflow"),
      "entity.name.type.skill.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "workflow@1c49650", "1c49650"),
      "constant.other.revision.workflow",
    ),
  );
  for (const field of ["run", "instructions", "cadence", "stops"])
    assert.ok(
      every(await scopesOf(epic, field), "string.unquoted.attribute.workflow"),
    );
  assert.ok(
    every(
      await scopesOf(epic, "2. Pick the next", "2."),
      "markup.list.numbered.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "`workflow next`"),
      "markup.inline.raw.string.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "Review every", "60 minutes"),
      "markup.bold.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "note 2026-11-09T13:40:00Z", "note"),
      "keyword.other.comment.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "note 2026-11-09T13:40:00Z", "2026-11-09T13:40:00Z"),
      "constant.other.timestamp.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "keep _Markdown_", "Markdown"),
      "markup.italic.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "status       active", "active"),
      "constant.language.status.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(epic, "derives_from [@plan", "]"),
      "punctuation.section.brackets.end.workflow",
    ),
  );

  const phase = await readFile(
    new URL("test/fixtures/vscode/input/prose/P1.task", root),
    "utf8",
  );
  assert.ok(
    every(
      await scopesOf(phase, "phase P1", "P1"),
      "entity.name.identifier.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "**Gates:**", "Gates:"),
      "markup.bold.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "a prose line indented deeper", "a prose line"),
      "meta.multiline.block.workflow",
    ),
  );
  assert.ok(
    none(
      await scopesOf(phase, "a prose line indented deeper", "a prose line"),
      "markup.raw",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "comment 2026-11-09T10:00:00Z", "comment"),
      "keyword.other.comment.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "~~struck~~", "struck"),
      "markup.strikethrough.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "    T4", "T4"),
      "entity.name.identifier.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "The **Pay** path", "Pay"),
      "markup.bold.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "priority    high", "high"),
      "constant.numeric.priority.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "### Task heading", "Task heading"),
      "markup.heading.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "const value", "const value"),
      "meta.embedded.block.typescript",
    ),
  );
  assert.ok(
    none(
      await scopesOf(phase, "const value", "@T4"),
      "variable.other.reference.workflow",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "After the block", "italic"),
      "markup.italic.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "1. The cases pass.", "1."),
      "markup.list.numbered.markdown",
    ),
  );
  assert.ok(
    every(
      await scopesOf(phase, "Done with [link]", "https://example.com"),
      "markup.underline.link.markdown",
    ),
  );
});
