import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type { IOnigLib, StateStack } from "vscode-textmate";

import {
  workflowMarkdownLinksGrammar,
  workflowRecordTagsGrammar,
} from "../vscode/workflow-grammar.js";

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
const linksScope = "source.workflow-markdown-links";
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
    getInjections: (scope) => [
      ...(hosts.includes(scope) ? [injectionScope] : []),
      ...(scope === "text.html.markdown" ? [linksScope] : []),
    ],
    loadGrammar: async (scope) => {
      if (scope === "text.html.markdown")
        return parseRawGrammar(JSON.stringify(markdown), "markdown.json");
      const file = {
        [injectionScope]: "workflow-record-tags.tmLanguage.json",
        [linksScope]: "workflow-markdown-links.tmLanguage.json",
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

const links = [
  ["@plan.Rules", "variable.other.reference.workflow"],
  ["@plan.Rules.D3", "variable.other.reference.workflow"],
  ["@task.V3.T106", "variable.other.reference.workflow"],
  ["@spec.Turn.R4", "variable.other.reference.workflow"],
  ["@epic.V3", "variable.other.reference.workflow"],
  ["@phase.V3.P5", "variable.other.reference.workflow"],
  ["code:src/a.ts", "meta.link.code.workflow"],
  ["code:src/a.ts:12", "meta.link.code.workflow"],
  ["code:src/a.ts#Sym", "meta.link.code.workflow"],
  ["code:src/a.ts?", "meta.link.code.workflow"],
  ["skill:wk", "meta.link.skill.workflow"],
  ["skill:wk#Heading-one", "meta.link.skill.workflow"],
] as const;

test("Markdown scopes built-in record, code and skill links whole; code stays untouched", async () => {
  const md = await tokenize("text.html.markdown", [
    ...links.map(([link]) => `See ${link}, then more.`),
    ...links.map(([link]) => `Ends ${link}.`),
    `In code \`@task.V3.T106 code:src/a.ts skill:wk\` here.`,
    "```",
    "@task.V3.T106 code:src/a.ts skill:wk",
    "```",
    "<!-- @task.V3.T106 -->",
    "[label](@task.V3.T106)",
  ]);
  // A link may be several tokens (its parts have scopes of their own) but all of it, and only it, has the scope.
  const hasScope = (row: { text: string; scopes: string[] }[], link: string, scope: string) =>
    row
      .filter((token) => token.scopes.includes(scope))
      .map((token) => token.text)
      .join("") === link;
  links.forEach(([link, scope], index) => {
    assert.ok(hasScope(md[index]!, link, scope), `${link} is one token scoped ${scope}`);
    assert.ok(
      hasScope(md[links.length + index]!, link, scope),
      `${link} before a sentence full stop is one token scoped ${scope}`,
    );
  });
  for (const row of [md[24]!, md[26]!, md[27]!])
    for (const token of row)
      assert.ok(
        !token.scopes.some((scope) => scope.endsWith(".workflow")),
        `${token.text} in code has no workflow scope: ${token.scopes.join(" ")}`,
      );
});

test("the .task grammar tokens for built-in links are unchanged by the Markdown injection", async () => {
  const lines = [
    "task T1",
    "description",
    "    See @plan.Rules.D3, code:src/a.ts:12#Sym and skill:wk#Heading.",
  ];
  const withInjection = await tokenize("source.workflow-artifact", lines);
  const registry = new Registry({
    onigLib: createOnigLib(),
    loadGrammar: async (scope) =>
      scope === "source.workflow-artifact"
        ? parseRawGrammar(await readFile(syntaxes("workflow.tmLanguage.json"), "utf8"), "w.json")
        : null,
  });
  const grammar = await registry.loadGrammar("source.workflow-artifact");
  assert.ok(grammar);
  let state: StateStack | null = null;
  const bare = lines.map((line) => {
    const result = grammar.tokenizeLine(line, state);
    state = result.ruleStack;
    return result.tokens.map(({ startIndex, endIndex, scopes }) => ({
      text: line.slice(startIndex, endIndex),
      scopes,
    }));
  });
  registry.dispose();
  assert.deepEqual(withInjection, bare);
});

test("the generated Markdown links grammar matches its source and is registered", async () => {
  const generated = JSON.parse(
    await readFile(syntaxes("workflow-markdown-links.tmLanguage.json"), "utf8"),
  );
  assert.deepEqual(generated, JSON.parse(JSON.stringify(workflowMarkdownLinksGrammar())));
  assert.equal(generated.scopeName, linksScope);
  const manifest = JSON.parse(
    await readFile(fileURLToPath(new URL("../../vscode/package.json", import.meta.url)), "utf8"),
  ) as { contributes: { grammars: { scopeName: string; injectTo?: string[]; path: string }[] } };
  const entry = manifest.contributes.grammars.find(({ scopeName }) => scopeName === linksScope);
  assert.ok(entry, "the manifest registers the links grammar");
  assert.deepEqual(entry.injectTo, ["text.html.markdown"]);
  assert.equal(entry.path, "./syntaxes/workflow-markdown-links.tmLanguage.json");
});
