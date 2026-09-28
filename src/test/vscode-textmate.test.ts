import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type { IOnigLib, StateStack } from "vscode-textmate";

const { parseRawGrammar, Registry } = createRequire(import.meta.url)(
  "vscode-textmate",
) as typeof import("vscode-textmate");
const oniguruma = createRequire(import.meta.url)(
  "vscode-oniguruma",
) as typeof import("vscode-oniguruma");

interface ExpectedScope {
  readonly line: number;
  readonly text: string;
  readonly scope?: string;
  readonly notScope?: string;
  readonly occurrence?: "last";
}

interface TokenSpan {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly scopes: readonly string[];
}

const grammarPath = fileURLToPath(
  new URL("../../vscode/syntaxes/workflow.tmLanguage.json", import.meta.url),
);
const fixturePath = new URL(
  "../../test/fixtures/vscode/input/textmate.spec",
  import.meta.url,
);
const expectedPath = new URL(
  "../../test/fixtures/vscode/expected/textmate.tokens.json",
  import.meta.url,
);
const markdownGrammarPath =
  process.env.VSCODE_MARKDOWN_GRAMMAR_PATH ??
  fileURLToPath(
    new URL(
      "../../test/fixtures/vscode/input/markdown-inline.tmLanguage.json",
      import.meta.url,
    ),
  );

async function createOnigLib(): Promise<IOnigLib> {
  const wasmPath = fileURLToPath(
    new URL(
      "../../node_modules/vscode-oniguruma/release/onig.wasm",
      import.meta.url,
    ),
  );
  const wasm = await readFile(wasmPath);
  const wasmBytes = wasm.buffer.slice(
    wasm.byteOffset,
    wasm.byteOffset + wasm.byteLength,
  ) as ArrayBuffer;
  await oniguruma.loadWASM(wasmBytes);
  return {
    createOnigScanner: oniguruma.createOnigScanner,
    createOnigString: oniguruma.createOnigString,
  };
}

test("workflow TextMate grammar scopes inline code and canonical priorities", async (t) => {
  const priorityScope = "constant.numeric.priority.workflow";
  // The shared TextMate fixture still uses the pre-T1J P1 spelling; adapt it
  // in-memory so its priority example follows the canonical artifact syntax.
  const source = (await readFile(fixturePath, "utf8")).replace(
    "priority P1",
    "priority high",
  );
  const expected = (
    JSON.parse(await readFile(expectedPath, "utf8")) as ExpectedScope[]
  ).map((token) =>
    token.scope === priorityScope && token.text === "P1"
      ? { ...token, text: "high" }
      : token,
  );
  const grammarText = await readFile(grammarPath, "utf8");
  const grammarDefinition = JSON.parse(grammarText) as {
    readonly repository?: Readonly<
      Record<
        string,
        {
          readonly patterns?: readonly { readonly include?: string }[];
        }
      >
    >;
  };
  assert.deepEqual(
    grammarDefinition.repository?.["inline-prose"]?.patterns?.map(
      ({ include }) => include,
    ),
    [
      "text.html.markdown#escape",
      "text.html.markdown#raw",
      "text.html.markdown#bold",
      "text.html.markdown#italic",
      "#reference",
    ],
  );
  const rawGrammar = parseRawGrammar(grammarText, grammarPath);
  const markdownGrammar = parseRawGrammar(
    await readFile(markdownGrammarPath, "utf8"),
    markdownGrammarPath,
  );
  const registry = new Registry({
    onigLib: createOnigLib(),
    loadGrammar: async (scopeName) => {
      if (scopeName === "source.workflow-artifact") {
        return rawGrammar;
      }
      if (scopeName === "text.html.markdown") {
        return markdownGrammar;
      }
      return null;
    },
  });
  t.after(() => registry.dispose());

  const grammar = await registry.loadGrammar("source.workflow-artifact");
  assert.ok(grammar);

  const formatted = "source **Scope:** _scope_ `scope`";
  const formattedTokens = grammar.tokenizeLine(formatted, null).tokens;
  for (const [text, scope] of [
    ["Scope:", "markup.bold.markdown"],
    ["scope", "markup.italic.markdown"],
    ["`scope`", "markup.inline.raw.string.markdown"],
  ] as const) {
    const start = formatted.indexOf(text);
    const token = formattedTokens.find(
      ({ startIndex, endIndex }) => start >= startIndex && start < endIndex,
    );
    assert.ok(token?.scopes.includes(scope), `${text} should include ${scope}`);
  }
  for (const key of ["satisfies", "derives_from"]) {
    const line = `${key} [@plan.RebuildWorkflow.O1]`;
    const keyToken: TokenSpan | undefined = grammar
      .tokenizeLine(line, null)
      .tokens.find(
        ({ startIndex, endIndex }) => startIndex === 0 && endIndex > 0,
      );
    assert.ok(
      keyToken?.scopes.includes("string.unquoted.attribute.workflow"),
      `${key} should use the theme's default string foreground scope`,
    );
  }

  for (const priority of ["low", "medium", "high", "max", "P0"]) {
    const line = `            priority ${priority}`;
    const valueStart = line.indexOf(priority);
    const valueEnd = valueStart + priority.length;
    const priorityTokens: TokenSpan[] = grammar
      .tokenizeLine(line, null)
      .tokens.filter(
        ({ startIndex, endIndex }) =>
          endIndex > valueStart && startIndex < valueEnd,
      );
    assert.ok(priorityTokens.length, `no token covers priority ${priority}`);
    assert.equal(
      priorityTokens.every((token) => token.scopes.includes(priorityScope)),
      priority !== "P0",
      `priority ${priority} should ${priority === "P0" ? "not " : ""}include ${priorityScope}, got ${priorityTokens.map(({ scopes }) => scopes.join(" ")).join(" | ")}`,
    );
  }

  for (const lineEnding of ["\n", "\r\n"]) {
    const lineEndingName = lineEnding === "\n" ? "LF" : "CRLF";
    const lines = source.replace(/\r?\n/g, lineEnding).split(lineEnding);
    let state: StateStack | null = null;
    const tokensByLine: TokenSpan[][] = [];
    for (const line of lines) {
      const result = grammar.tokenizeLine(line, state);
      state = result.ruleStack;
      tokensByLine.push(result.tokens);
    }

    for (const expectedToken of expected) {
      const line = lines[expectedToken.line - 1];
      assert.ok(line, `fixture is missing line ${expectedToken.line}`);
      const start =
        expectedToken.occurrence === "last"
          ? line.lastIndexOf(expectedToken.text)
          : line.indexOf(expectedToken.text);
      assert.notEqual(
        start,
        -1,
        `fixture line ${expectedToken.line} is missing ${expectedToken.text}`,
      );
      const end = start + expectedToken.text.length;
      const coveringTokens = (
        tokensByLine[expectedToken.line - 1] ?? []
      ).filter(
        ({ startIndex, endIndex }) => endIndex > start && startIndex < end,
      );
      assert.ok(
        coveringTokens.length,
        `no token covers ${expectedToken.text} on line ${expectedToken.line}`,
      );

      let coveredUntil = start;
      for (const token of coveringTokens) {
        assert.ok(
          token.startIndex <= coveredUntil,
          `${expectedToken.text} has an uncovered character at ${coveredUntil} on line ${expectedToken.line}`,
        );
        if (expectedToken.scope) {
          assert.ok(
            token.scopes.includes(expectedToken.scope),
            `${expectedToken.text} on line ${expectedToken.line} should include ${expectedToken.scope} across its full span with ${lineEndingName}, got ${token.scopes.join(" ")}`,
          );
        }
        coveredUntil = Math.max(coveredUntil, token.endIndex);
      }
      assert.ok(
        coveredUntil >= end,
        `${expectedToken.text} is only tokenized through ${coveredUntil} on line ${expectedToken.line}`,
      );
      if (expectedToken.notScope) {
        for (const token of coveringTokens) {
          assert.ok(
            !token.scopes.includes(expectedToken.notScope),
            "scope should not include " +
              expectedToken.notScope +
              " on line " +
              expectedToken.line +
              " with " +
              lineEndingName,
          );
        }
      }
    }
  }
});
