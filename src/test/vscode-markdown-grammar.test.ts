import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type { IOnigLib, StateStack } from "vscode-textmate";

import { workflowRecordTagsGrammar } from "../vscode/workflow-grammar.js";

// V6 of wiki/proposals/2026-11-20-wiki-records-tests.md: tags are scoped in Markdown and in the
// record grammars by one injection grammar, and the generated files stay in sync with their source.

const { parseRawGrammar, Registry } = createRequire(import.meta.url)(
  "vscode-textmate",
) as typeof import("vscode-textmate");
const oniguruma = createRequire(import.meta.url)(
  "vscode-oniguruma",
) as typeof import("vscode-oniguruma");

const syntaxes = (name: string) =>
  fileURLToPath(new URL(`../../vscode/syntaxes/${name}`, import.meta.url));
const injectionScope = "source.workflow-record-tags";
const hosts = [
  "text.html.markdown",
  "source.workflow-artifact",
  "source.workflow-log",
];

// A stand-in for VS Code's Markdown grammar with the scopes the injection must leave alone.
const markdown = {
  scopeName: "text.html.markdown",
  patterns: [
    {
      name: "markup.fenced_code.block.markdown",
      begin: "^```.*$",
      end: "^```$",
    },
    { name: "markup.inline.raw.string.markdown", match: "`[^`]*`" },
    { name: "markup.heading.markdown", match: "^#{1,6} .*?(?=\\[|$)" },
  ],
};

async function createOnigLib(): Promise<IOnigLib> {
  const wasm = await readFile(
    fileURLToPath(
      new URL("../../node_modules/vscode-oniguruma/release/onig.wasm", import.meta.url),
    ),
  );
  await oniguruma.loadWASM(
    wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer,
  );
  return {
    createOnigScanner: oniguruma.createOnigScanner,
    createOnigString: oniguruma.createOnigString,
  };
}

async function tokenize(scopeName: string, lines: readonly string[]) {
  const registry = new Registry({
    onigLib: createOnigLib(),
    getInjections: (scope) => (hosts.includes(scope) ? [injectionScope] : []),
    loadGrammar: async (scope) => {
      if (scope === "text.html.markdown")
        return parseRawGrammar(JSON.stringify(markdown), "markdown.json");
      const file = {
        [injectionScope]: "workflow-record-tags.tmLanguage.json",
        "source.workflow-artifact": "workflow.tmLanguage.json",
        "source.workflow-log": "workflow-log.tmLanguage.json",
      }[scope];
      return file
        ? parseRawGrammar(await readFile(syntaxes(file), "utf8"), file)
        : null;
    },
  });
  const grammar = await registry.loadGrammar(scopeName);
  assert.ok(grammar);
  let state: StateStack | null = null;
  const rows = lines.map((line) => {
    const result = grammar.tokenizeLine(line, state);
    state = result.ruleStack;
    return result.tokens.map(({ startIndex, endIndex, scopes }) => ({
      text: line.slice(startIndex, endIndex),
      scopes,
    }));
  });
  registry.dispose();
  return rows;
}

function scopesOf(row: { text: string; scopes: string[] }[], text: string) {
  const token = row.find((entry) => entry.text === text);
  assert.ok(token, `a token of exactly ${JSON.stringify(text)} in ${JSON.stringify(row.map((entry) => entry.text))}`);
  return token.scopes;
}

const tagScopes = {
  "[": "punctuation.definition.tag.begin.workflow",
  decided: "keyword.other.tag-verb.workflow",
  "agent opus": "entity.name.tag.judge.workflow",
  "2026-11-20": "constant.numeric.date.workflow",
  "because it is so": "string.unquoted.tag-detail.workflow",
  "]": "punctuation.definition.tag.end.workflow",
} as const;

function assertTag(row: { text: string; scopes: string[] }[]) {
  const found = new Set<string>();
  for (const [text, scope] of Object.entries(tagScopes)) {
    const scopes = scopesOf(row, text);
    assert.ok(scopes.includes(scope), `${text} is ${scope}, got ${scopes.join(" ")}`);
    found.add(scope);
  }
  assert.equal(found.size, Object.keys(tagScopes).length, "every part has its own scope");
}

const tag = "[decided: agent opus 2026-11-20; because it is so]";

test("V6 tags are scoped in Markdown, record prose and logs; code is untouched", async () => {
  const md = await tokenize("text.html.markdown", [
    `## Item ${tag}`,
    `Text with ${tag} inline and @kind.name#slug and @#slug.`,
    `Not a tag in \`${tag}\` code.`,
    "```",
    tag,
    "```",
    "A [plain] bracket and [decided: soon] stay prose.",
  ]);
  assertTag(md[0]!);
  assertTag(md[1]!);
  for (const link of ["@kind.name#slug", "@#slug"])
    assert.ok(scopesOf(md[1]!, link).includes("variable.other.reference.workflow"));
  for (const row of [md[2]!, md[4]!, md[6]!])
    for (const token of row)
      assert.ok(
        !token.scopes.some((scope) => scope.endsWith(".workflow")),
        `${token.text} in code or prose has no workflow scope: ${token.scopes.join(" ")}`,
      );

  const task = await tokenize("source.workflow-artifact", [
    "epic         Road",
    "note 2026-11-09T03:15:00Z",
    `    A ${tag} in a note.`,
    `    Code \`${tag}\` here.`,
    "    ```",
    `    ${tag}`,
    "    ```",
  ]);
  assertTag(task[2]!);
  for (const row of [task[3]!, task[5]!])
    for (const token of row)
      assert.ok(
        !token.scopes.includes(tagScopes.decided),
        `${token.text} in code has no tag scope`,
      );

  const log = await tokenize("source.workflow-log", [
    "log notes",
    "note 2026-11-09T03:15:00Z",
    `    A ${tag} in a log.`,
  ]);
  assertTag(log[2]!);
});

test("V6 the generated injection grammar matches its source and is registered", async () => {
  const generated = JSON.parse(
    await readFile(syntaxes("workflow-record-tags.tmLanguage.json"), "utf8"),
  );
  assert.deepEqual(generated, JSON.parse(JSON.stringify(workflowRecordTagsGrammar())));
  assert.equal(generated.scopeName, injectionScope);

  const manifest = JSON.parse(
    await readFile(fileURLToPath(new URL("../../vscode/package.json", import.meta.url)), "utf8"),
  ) as { contributes: { grammars: { scopeName: string; injectTo?: string[]; path: string }[] } };
  const entry = manifest.contributes.grammars.find(
    ({ scopeName }) => scopeName === injectionScope,
  );
  assert.ok(entry, "the manifest registers the injection grammar");
  assert.deepEqual(entry.injectTo, hosts);
  assert.equal(entry.path, "./syntaxes/workflow-record-tags.tmLanguage.json");
});
