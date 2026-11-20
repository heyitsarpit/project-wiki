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
    grammarDefinition.repository?.["prose-inline"]?.patterns
      ?.map(({ include }) => include)
      .slice(0, 3),
    ["#reference", "#code-link", "#skill-link"],
    "workflow links come before every Markdown inline rule",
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

  const editorLines = [
    "plan Verification",
    "title   Verification strategy",
    "goal",
    "    Keep a clear goal.",
    "verification",
    "    V1  Run **focused checks** for this plan.",
    "        description References @V1 and @plan.Verification.V1.",
    "    V2  Confirm the generated workspace view.",
    "outcomes",
    "    O1  Expected result",
    "",
    "spec RootInvariants",
    "invariants",
    "    I1 module-wide invariant [@R1]",
    "coverage",
    "    @R1   enforced_by [@I1], a check    open_by [@Q1]",
    "",
    "epic         V3",
    "skill        to-loop@9b1dd09",
    "run",
    "    1. Read this file.",
    "note 2026-11-09T03:15:00Z",
    "    Call for the user's read about @task.V3.T7.",
    "",
  ];
  let editorState: StateStack | null = null;
  const editorTokens: TokenSpan[][] = [];
  for (const line of editorLines) {
    const result = grammar.tokenizeLine(line, editorState);
    editorState = result.ruleStack;
    editorTokens.push(result.tokens);
  }
  const scopesFor = (line: string, lineNumber: number, text: string) => {
    const start = line.indexOf(text);
    assert.notEqual(start, -1, `${line} should contain ${text}`);
    const end = start + text.length;
    return (editorTokens[lineNumber] ?? [])
      .filter(
        ({ startIndex, endIndex }) => endIndex > start && startIndex < end,
      )
      .map(({ scopes }) => scopes);
  };
  const coverageEntry = "    @R1   enforced_by [@I1], a check    open_by [@Q1]";
  const coverageEntryLine = editorLines.indexOf(coverageEntry);
  for (const key of ["enforced_by", "open_by"]) {
    assert.ok(
      scopesFor(coverageEntry, coverageEntryLine, key)
        .flat()
        .includes("string.unquoted.attribute.workflow"),
      `${key} on a one-line coverage entry uses the attribute scope`,
    );
  }
  for (const reference of ["@R1", "@I1", "@Q1"]) {
    assert.ok(
      scopesFor(coverageEntry, coverageEntryLine, reference)
        .flat()
        .includes("variable.other.reference.workflow"),
      `${reference} on a one-line coverage entry uses the reference scope`,
    );
  }
  const verificationLine = editorLines.indexOf("verification");
  assert.ok(
    scopesFor(editorLines[verificationLine]!, verificationLine, "verification")
      .flat()
      .includes("entity.name.section.workflow"),
    "Plan verification should use the section scope",
  );
  const verificationItemLine = "    V1  Run **focused checks** for this plan.";
  const verificationItemLineNumber = editorLines.indexOf(verificationItemLine);
  assert.ok(
    scopesFor(verificationItemLine, verificationItemLineNumber, "V1")
      .flat()
      .includes("entity.name.identifier.workflow"),
    "verification objects should use the stable-ID scope",
  );
  assert.ok(
    scopesFor(
      verificationItemLine,
      verificationItemLineNumber,
      "focused checks",
    )
      .flat()
      .includes("markup.bold.markdown"),
    "verification object titles should retain Markdown highlighting",
  );
  const verificationDescription =
    "        description References @V1 and @plan.Verification.V1.";
  const verificationDescriptionLine = editorLines.indexOf(
    verificationDescription,
  );
  for (const reference of ["@V1", "@plan.Verification.V1"]) {
    assert.ok(
      scopesFor(verificationDescription, verificationDescriptionLine, reference)
        .flat()
        .includes("variable.other.reference.workflow"),
      `${reference} should use the workflow reference scope`,
    );
  }
  const outcomesLine = editorLines.indexOf("outcomes");
  assert.ok(
    scopesFor(editorLines[outcomesLine]!, outcomesLine, "outcomes")
      .flat()
      .includes("entity.name.section.workflow"),
    "the next Plan section should end verification objects",
  );
  const invariantsLine = editorLines.indexOf("invariants");
  assert.ok(
    scopesFor("invariants", invariantsLine, "invariants")
      .flat()
      .includes("entity.name.section.workflow"),
    "module invariants should use the shared section scope",
  );
  const invariantLine = "    I1 module-wide invariant [@R1]";
  const invariantLineNumber = editorLines.indexOf(invariantLine);
  assert.ok(
    scopesFor(invariantLine, invariantLineNumber, "I1")
      .flat()
      .includes("entity.name.identifier.workflow"),
    "module invariant declarations should use the stable-ID scope",
  );
  assert.ok(
    scopesFor(invariantLine, invariantLineNumber, "@R1")
      .flat()
      .includes("variable.other.reference.workflow"),
    "module invariant citations should use the reference scope",
  );

  const runLine = editorLines.indexOf("run");
  assert.ok(
    scopesFor("run", runLine, "run")
      .flat()
      .includes("string.unquoted.attribute.workflow"),
    "Epic loop sections should open a multiline text block",
  );
  const noteLine = "note 2026-11-09T03:15:00Z";
  const noteLineNumber = editorLines.indexOf(noteLine);
  assert.ok(
    scopesFor(noteLine, noteLineNumber, "note")
      .flat()
      .includes("keyword.other.comment.workflow"),
    "Epic notes should use the dated-entry keyword scope",
  );
  assert.ok(
    scopesFor(noteLine, noteLineNumber, "2026-11-09T03:15:00Z")
      .flat()
      .includes("constant.other.timestamp.workflow"),
    "Epic note timestamps should use the timestamp scope",
  );
  const noteBody = "    Call for the user's read about @task.V3.T7.";
  assert.ok(
    scopesFor(noteBody, editorLines.indexOf(noteBody), "@task.V3.T7")
      .flat()
      .includes("variable.other.reference.workflow"),
    "references in a note body should use the reference scope",
  );

  const languageConfiguration = JSON.parse(
    await readFile(
      fileURLToPath(
        new URL("../../vscode/language-configuration.json", import.meta.url),
      ),
      "utf8",
    ),
  ) as {
    readonly indentationRules: {
      readonly increaseIndentPattern: string;
      readonly decreaseIndentPattern: string;
    };
  };
  const increaseIndent = new RegExp(
    languageConfiguration.indentationRules.increaseIndentPattern,
  );
  const decreaseIndent = new RegExp(
    languageConfiguration.indentationRules.decreaseIndentPattern,
  );
  assert.ok(increaseIndent.test("verification"));
  assert.ok(increaseIndent.test("invariants"));
  assert.ok(increaseIndent.test("    invariants"));
  assert.ok(decreaseIndent.test("invariants"));
  assert.ok(!decreaseIndent.test("    invariants"));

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
