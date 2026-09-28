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
  readonly scope: string;
  readonly notScope?: string;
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

test("workflow TextMate grammar scopes syntax roles and indentation boundaries", async (t) => {
  const source = await readFile(fixturePath, "utf8");
  const expected = JSON.parse(
    await readFile(expectedPath, "utf8"),
  ) as ExpectedScope[];
  const rawGrammar = parseRawGrammar(
    await readFile(grammarPath, "utf8"),
    grammarPath,
  );
  const registry = new Registry({
    onigLib: createOnigLib(),
    loadGrammar: async (scopeName) =>
      scopeName === "source.workflow-artifact" ? rawGrammar : null,
  });
  t.after(() => registry.dispose());

  const grammar = await registry.loadGrammar("source.workflow-artifact");
  assert.ok(grammar);

  let state: StateStack | null = null;
  const lines = source.split(/\r?\n/);
  const tokensByLine: TokenSpan[][] = [];
  for (const line of lines) {
    const result = grammar.tokenizeLine(line, state);
    state = result.ruleStack;
    tokensByLine.push(result.tokens);
  }

  for (const expectedToken of expected) {
    const line = lines[expectedToken.line - 1];
    assert.ok(line, `fixture is missing line ${expectedToken.line}`);
    const start = line.indexOf(expectedToken.text);
    assert.notEqual(
      start,
      -1,
      `fixture line ${expectedToken.line} is missing ${expectedToken.text}`,
    );
    const end = start + expectedToken.text.length;
    const coveringTokens = (tokensByLine[expectedToken.line - 1] ?? []).filter(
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
      assert.ok(
        token.scopes.includes(expectedToken.scope),
        `${expectedToken.text} on line ${expectedToken.line} should include ${expectedToken.scope} across its full span, got ${token.scopes.join(" ")}`,
      );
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
          "scope should end at line " +
            expectedToken.line +
            ": " +
            expectedToken.notScope,
        );
      }
    }
  }
});
