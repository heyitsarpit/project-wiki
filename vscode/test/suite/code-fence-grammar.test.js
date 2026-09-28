import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import * as vscode from "vscode";

const require = createRequire(import.meta.url);
const { parseRawGrammar, Registry } = require("vscode-textmate");
const oniguruma = require("vscode-oniguruma");

const embeddedLanguages = {
  "meta.embedded.block.javascript": "javascript",
  "meta.embedded.block.typescript": "typescript",
  "meta.embedded.block.typescriptreact": "typescriptreact",
  "meta.embedded.block.python": "python",
  "meta.embedded.block.shellscript": "shellscript",
  "meta.embedded.block.json": "json",
  "meta.embedded.block.jsonc": "jsonc",
  "meta.embedded.block.yaml": "yaml",
  "meta.embedded.block.html": "html",
  "meta.embedded.block.css": "css",
  "meta.embedded.block.sql": "sql",
};

const markdownFenceRules = [
  ["fenced-code-javascript", "fenced_code_block_js"],
  ["fenced-code-typescript", "fenced_code_block_ts"],
  ["fenced-code-typescriptreact", "fenced_code_block_tsx"],
  ["fenced-code-python", "fenced_code_block_python"],
  ["fenced-code-shell", "fenced_code_block_shell"],
  ["fenced-code-json", "fenced_code_block_json"],
  ["fenced-code-jsonc", "fenced_code_block_jsonc"],
  ["fenced-code-yaml", "fenced_code_block_yaml"],
  ["fenced-code-html", "fenced_code_block_basic"],
  ["fenced-code-css", "fenced_code_block_css"],
  ["fenced-code-sql", "fenced_code_block_sql"],
];

function contributedGrammarPaths() {
  const result = new Map();
  for (const extension of vscode.extensions.all) {
    const grammars = extension.packageJSON?.contributes?.grammars;
    if (!Array.isArray(grammars)) continue;
    for (const grammar of grammars) {
      if (
        typeof grammar.scopeName === "string" &&
        typeof grammar.path === "string"
      ) {
        result.set(
          grammar.scopeName,
          path.resolve(extension.extensionPath, grammar.path),
        );
      }
    }
  }
  return result;
}

function tokensFor(tokensByLine, lines, text) {
  const lineNumber = lines.findIndex((line) => line.includes(text));
  assert.notEqual(lineNumber, -1, `fixture contains ${text}`);
  const start = lines[lineNumber].indexOf(text);
  const end = start + text.length;
  const tokens = tokensByLine[lineNumber].filter(
    ({ startIndex, endIndex }) => endIndex > start && startIndex < end,
  );
  assert.ok(tokens.length, `tokens cover ${text}`);
  return tokens;
}

function scopesFor(tokensByLine, lines, text) {
  return tokensFor(tokensByLine, lines, text).flatMap(({ scopes }) => scopes);
}

suite("Workflow fenced code grammar integration", () => {
  test("registers embedded languages and maps Markdown raw scopes", () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension, "development extension is present in the host");
    const manifest = extension.packageJSON;
    const grammar = manifest.contributes.grammars.find(
      ({ scopeName }) => scopeName === "source.workflow-artifact",
    );
    assert.ok(grammar, "workflow grammar is contributed");
    assert.deepEqual(grammar.embeddedLanguages, embeddedLanguages);

    const rawScopeMapping = manifest.contributes.semanticTokenScopes.find(
      ({ language, scopes }) =>
        language === "code-spec" && scopes["string.documentation"],
    )?.scopes["string.documentation"];
    assert.deepEqual(rawScopeMapping, ["markup.inline.raw.string.markdown"]);
  });

  test("uses bundled fences and scopes markerless field continuations", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension, "development extension is present in the host");
    const markdownExtension = vscode.extensions.all.find(
      (candidate) =>
        candidate.packageJSON?.publisher === "vscode" &&
        candidate.packageJSON?.name === "markdown",
    );
    assert.ok(
      markdownExtension,
      "bundled Markdown basics extension is available",
    );

    const paths = contributedGrammarPaths();
    const markdownGrammarPath = paths.get("text.html.markdown");
    const workflowGrammarPath = path.join(
      extension.extensionPath,
      "syntaxes/workflow.tmLanguage.json",
    );
    assert.ok(markdownGrammarPath, "bundled Markdown grammar is registered");
    const [markdownText, workflowText, source] = await Promise.all([
      readFile(markdownGrammarPath, "utf8"),
      readFile(workflowGrammarPath, "utf8"),
      readFile(
        path.resolve(
          extension.extensionPath,
          "../test/fixtures/vscode/input/textmate.spec",
        ),
        "utf8",
      ),
    ]);
    const markdownGrammar = JSON.parse(markdownText);
    const workflowGrammar = JSON.parse(workflowText);
    assert.deepEqual(
      workflowGrammar.repository.escape,
      markdownGrammar.repository.escape,
    );
    assert.deepEqual(
      workflowGrammar.repository["inline-code"],
      markdownGrammar.repository.raw,
    );
    for (const [workflowName, markdownName] of markdownFenceRules) {
      assert.deepEqual(
        workflowGrammar.repository[workflowName],
        markdownGrammar.repository[markdownName],
        `${workflowName} follows the installed Markdown ${markdownName} rule`,
      );
    }

    const wasmPath = require.resolve("vscode-oniguruma/release/onig.wasm");
    const wasm = await readFile(wasmPath);
    await oniguruma.loadWASM(
      wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength),
    );
    const registry = new Registry({
      onigLib: {
        createOnigScanner: oniguruma.createOnigScanner,
        createOnigString: oniguruma.createOnigString,
      },
      loadGrammar: async (scopeName) => {
        if (scopeName === "source.workflow-artifact") {
          return parseRawGrammar(workflowText, workflowGrammarPath);
        }
        const grammarPath = paths.get(scopeName);
        return grammarPath
          ? parseRawGrammar(await readFile(grammarPath, "utf8"), grammarPath)
          : null;
      },
    });

    try {
      const grammar = await registry.loadGrammar("source.workflow-artifact");
      assert.ok(grammar);
      const lines = source.split(/\r?\n/);
      const tokensByLine = [];
      let state = null;
      for (const line of lines) {
        const result = grammar.tokenizeLine(line, state);
        state = result.ruleStack;
        tokensByLine.push(result.tokens);
      }

      const embeddedExamples = [
        ["@FENCE_JS", "meta.embedded.block.javascript"],
        ["@FENCE_TS", "meta.embedded.block.typescript"],
        ["@FENCE_TSX", "meta.embedded.block.typescriptreact"],
        ["@FENCE_PY", "meta.embedded.block.python"],
        ["@FENCE_SH", "meta.embedded.block.shellscript"],
        ["@FENCE_JSON", "meta.embedded.block.json"],
        ["@FENCE_JSONC", "meta.embedded.block.jsonc"],
        ["@FENCE_YAML", "meta.embedded.block.yaml"],
        ["@FENCE_HTML", "meta.embedded.block.html"],
        ["@FENCE_CSS", "meta.embedded.block.css"],
        ["@FENCE_SQL", "meta.embedded.block.sql"],
      ];
      for (const [text, embeddedScope] of embeddedExamples) {
        const scopes = scopesFor(tokensByLine, lines, text);
        assert.ok(
          scopes.includes(embeddedScope),
          `${text} uses ${embeddedScope}`,
        );
        assert.ok(!scopes.includes("variable.other.reference.workflow"));
      }

      assert.ok(
        scopesFor(tokensByLine, lines, "const tsFence").includes(
          "storage.type.ts",
        ),
      );
      assert.ok(
        scopesFor(tokensByLine, lines, "@FENCE_TS").includes(
          "string.quoted.double.ts",
        ),
      );
      assert.ok(
        scopesFor(tokensByLine, lines, "jsonFence").includes(
          "support.type.property-name.json",
        ),
      );
      assert.ok(
        scopesFor(tokensByLine, lines, "@FENCE_JSON").includes(
          "string.quoted.double.json",
        ),
      );

      for (const text of ["@FENCE_UNTAGGED", "@FENCE_UNKNOWN"]) {
        const scopes = scopesFor(tokensByLine, lines, text);
        assert.ok(scopes.includes("markup.fenced_code.block.markdown"));
        assert.ok(!scopes.includes("variable.other.reference.workflow"));
      }

      const markerlessLines = [
        "spec Markerless",
        "status        proposed",
        "basis         Has **wrapped prose**",
        "              and @spec.Markerless.R1",
        "derives_from  [@plan.Source.D1,",
        "              @task.Other.T2",
        "              ]",
        "requirements",
        "    R1  First declaration",
        "        must  Keep **requirement prose**",
        "              and @spec.Markerless.R1",
        "    R2  Next declaration",
        "plan Wrapped",
        "    status  active",
        "    goal    First line of prose",
        "            continuation with **bold** text",
        "    outcomes",
        "        O1  Outcome declaration",
        "phase P1",
        "    tasks",
        "        T1",
        "            title     First task title",
        "                      title continuation with **bold**",
        "            status    open",
        "            priority  high",
        "            labels    [implementation,",
        "                      verification",
        "                      ]",
        "        T2",
        "            title     Next task title",
      ];
      const markerlessTokens = [];
      let markerlessState = null;
      for (const line of markerlessLines) {
        const result = grammar.tokenizeLine(line, markerlessState);
        markerlessState = result.ruleStack;
        markerlessTokens.push(result.tokens);
      }

      const basisContinuation = scopesFor(
        markerlessTokens,
        markerlessLines,
        "and @spec.Markerless.R1",
      );
      assert.ok(basisContinuation.includes("meta.attribute.workflow"));
      assert.ok(
        basisContinuation.includes("string.unquoted.attribute.workflow"),
      );
      assert.ok(
        basisContinuation.includes("variable.other.reference.workflow"),
      );
      assert.ok(
        scopesFor(markerlessTokens, markerlessLines, "wrapped prose").includes(
          "markup.bold.markdown",
        ),
      );
      assert.ok(
        scopesFor(markerlessTokens, markerlessLines, "@task.Other.T2").includes(
          "variable.other.reference.workflow",
        ),
      );
      assert.ok(
        scopesFor(markerlessTokens, markerlessLines, "]").includes(
          "punctuation.section.brackets.end.workflow",
        ),
      );
      assert.ok(
        scopesFor(
          markerlessTokens,
          markerlessLines,
          "requirement prose",
        ).includes("markup.bold.markdown"),
      );
      assert.ok(
        scopesFor(markerlessTokens, markerlessLines, "R2").includes(
          "entity.name.identifier.workflow",
        ),
        "the next declaration keeps its identifier scope after a wrapped field",
      );
      assert.ok(
        scopesFor(
          markerlessTokens,
          markerlessLines,
          "continuation with",
        ).includes("meta.multiline.block.workflow"),
      );
      assert.ok(
        scopesFor(markerlessTokens, markerlessLines, "bold** text").includes(
          "markup.bold.markdown",
        ),
      );
      assert.ok(
        scopesFor(
          markerlessTokens,
          markerlessLines,
          "title continuation",
        ).includes("entity.name.function.title.workflow"),
      );
      assert.ok(
        scopesFor(markerlessTokens, markerlessLines, "high").includes(
          "constant.numeric.priority.workflow",
        ),
      );
      assert.ok(
        scopesFor(markerlessTokens, markerlessLines, "proposed").includes(
          "constant.language.status.workflow",
        ),
      );
      assert.ok(
        scopesFor(markerlessTokens, markerlessLines, "verification").includes(
          "meta.attribute.workflow",
        ),
      );
      assert.ok(
        paths.has("source.ts"),
        "the host provides the TypeScript grammar",
      );
      assert.ok(paths.has("source.json"), "the host provides the JSON grammar");
    } finally {
      registry.dispose();
    }
  });
});
