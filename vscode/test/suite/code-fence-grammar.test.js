import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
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
        "    R2  Next declaration cites @R1",
        "open",
        "    Q1  An open question",
        "        assume  Check the local target",
        "                before accepting @R2",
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
        "            acceptance  First acceptance condition",
        "                          and @R2",
        "            deletion_reason  First deletion explanation",
        "                              continuation explanation",
        "            comment  2026-09-29T12:00:00Z",
        "                A comment continues with @R1 and **bold** text",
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
        !basisContinuation.includes("string.unquoted.attribute.workflow"),
      );
      assert.ok(
        basisContinuation.includes("variable.other.reference.workflow"),
      );
      assert.ok(
        scopesFor(markerlessTokens, markerlessLines, "basis").includes(
          "string.unquoted.attribute.workflow",
        ),
        "attribute keys use the theme string scope while prose keeps editor foreground",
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
        scopesFor(markerlessTokens, markerlessLines, "@R1").includes(
          "variable.other.reference.workflow",
        ),
        "formatter-shortened local references keep the reference scope",
      );
      assert.ok(
        scopesFor(markerlessTokens, markerlessLines, "assume").includes(
          "string.unquoted.attribute.workflow",
        ),
        "assume keys use the theme's string foreground",
      );
      assert.ok(
        scopesFor(
          markerlessTokens,
          markerlessLines,
          "before accepting",
        ).includes("meta.attribute.workflow"),
        "assume continuations retain their field scope",
      );
      assert.ok(
        scopesFor(
          markerlessTokens,
          markerlessLines,
          "acceptance condition",
        ).includes("meta.multiline.block.workflow"),
        "acceptance continuations retain their block scope",
      );
      assert.ok(
        scopesFor(
          markerlessTokens,
          markerlessLines,
          "deletion explanation",
        ).includes("meta.multiline.block.workflow"),
        "deletion_reason continuations retain their block scope",
      );
      assert.ok(
        scopesFor(
          markerlessTokens,
          markerlessLines,
          "comment continues",
        ).includes("meta.comment.entry.workflow"),
        "comment continuations retain their comment block scope",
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

      const repositoryRoot = path.resolve(extension.extensionPath, "..");
      const [{ formatSpec }, { formatPhaseTasks, formatPlan }] =
        await Promise.all([
          import(
            pathToFileURL(path.join(repositoryRoot, "dist/formatter.js")).href
          ),
          import(
            pathToFileURL(
              path.join(repositoryRoot, "dist/workflow-artifacts.js"),
            ).href
          ),
        ]);
      const tokenizeWorkflow = (text) => {
        const generatedLines = text.split(/\r?\n/);
        const generatedTokens = [];
        let generatedState = null;
        for (const line of generatedLines) {
          const result = grammar.tokenizeLine(line, generatedState);
          generatedState = result.ruleStack;
          generatedTokens.push(result.tokens);
        }
        return { lines: generatedLines, tokens: generatedTokens };
      };

      const specInput = await readFile(
        path.join(
          repositoryRoot,
          "test/fixtures/expected/qualified-references.spec",
        ),
        "utf8",
      );
      const longSpecInput = specInput.replace(
        "the requirements introduce stable local declaration IDs",
        `the requirements introduce stable local declaration IDs and preserve every authored observation across formatter-created continuation lines ${"additional prose remains live @R1 with **bold** and `inline-code` ".repeat(3)}`,
      );
      const parsedSpecOutput = formatSpec(longSpecInput);
      const parsedSpecTokens = tokenizeWorkflow(parsedSpecOutput);
      const specContinuation = scopesFor(
        parsedSpecTokens.tokens,
        parsedSpecTokens.lines,
        "additional prose remains live",
      );
      assert.ok(
        specContinuation.includes("meta.attribute.workflow"),
        "Spec parser-produced field wraps retain their field scope",
      );
      assert.ok(
        !specContinuation.includes("string.unquoted.attribute.workflow"),
        "Spec parser-produced prose keeps the editor foreground",
      );
      assert.ok(
        scopesFor(
          parsedSpecTokens.tokens,
          parsedSpecTokens.lines,
          "@R1",
        ).includes("variable.other.reference.workflow"),
        "Spec parser-produced local references keep the reference scope",
      );
      assert.ok(
        scopesFor(
          parsedSpecTokens.tokens,
          parsedSpecTokens.lines,
          "bold",
        ).includes("markup.bold.markdown"),
        "Spec parser-produced continuations preserve Markdown emphasis",
      );
      assert.ok(
        scopesFor(
          parsedSpecTokens.tokens,
          parsedSpecTokens.lines,
          "inline-code",
        ).includes("markup.inline.raw.string.markdown"),
        "Spec parser-produced continuations preserve inline-code styling",
      );

      const planInput = await readFile(
        path.join(
          repositoryRoot,
          "test/fixtures/cli/input/repair-cleanup-repository/workflow/plans/Workflow.plan",
        ),
        "utf8",
      );
      const longPlanInput = planInput
        .replace(
          "title   Cleanup references",
          `title   A long plan title stays prominent across parser-produced wraps ${"while preserving every authored word ".repeat(3)}`,
        )
        .replace(
          "Keep referenced tombstones valid.",
          `Keep referenced tombstones valid while preserving parser-created multiline prose and all of its words. ${"Additional plan text follows the value indentation for syntax highlighting. ".repeat(3)}\n\n        A second paragraph remains inside the plan goal.`,
        );
      for (const indentationWidth of [2, 4]) {
        const parsedPlanOutput = formatPlan(
          longPlanInput,
          "workflow/plans/Workflow.plan",
          { indentationWidth },
        );
        const parsedPlanTokens = tokenizeWorkflow(parsedPlanOutput);
        assert.ok(
          scopesFor(
            parsedPlanTokens.tokens,
            parsedPlanTokens.lines,
            "while preserving every authored word",
          ).includes("entity.name.function.title.workflow"),
          `Plan title wraps retain title scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          scopesFor(
            parsedPlanTokens.tokens,
            parsedPlanTokens.lines,
            "Additional plan text",
          ).includes("meta.multiline.block.workflow"),
          `Plan block wraps retain block scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          scopesFor(
            parsedPlanTokens.tokens,
            parsedPlanTokens.lines,
            "A second paragraph",
          ).includes("meta.multiline.block.workflow"),
          "blank lines keep the parser-produced paragraph inside its block scope",
        );
      }

      const taskInput = await readFile(
        path.join(
          repositoryRoot,
          "test/fixtures/cli/input/repair-cleanup-repository/workflow/tasks/Demo/P1.task",
        ),
        "utf8",
      );
      const labels = [
        `label${"a".repeat(30)}`,
        `label${"b".repeat(30)}`,
        `label${"c".repeat(30)}`,
        `label${"d".repeat(30)}`,
      ];
      const longTaskInput = taskInput
        .replace(
          "Remove unreferenced cleanup tombstone",
          `Remove unreferenced cleanup tombstone while preserving the parser-produced title continuation ${"with all title words intact ".repeat(3)}`,
        )
        .replace(
          "            priority low",
          `            priority low\n            labels [${labels.join(", ")}]`,
        )
        .replace(
          "It has no incoming references.",
          `It has no incoming references, and its full deletion explanation remains readable after wrapping. ${"Additional deletion context follows the aligned value column. ".repeat(2)}\n\n                A second deletion paragraph remains in this block.`,
        );
      for (const indentationWidth of [2, 4]) {
        const parsedTaskOutput = formatPhaseTasks(
          longTaskInput,
          "workflow/tasks/Demo/P1.task",
          { indentationWidth },
        );
        const parsedTaskTokens = tokenizeWorkflow(parsedTaskOutput);
        assert.ok(
          scopesFor(
            parsedTaskTokens.tokens,
            parsedTaskTokens.lines,
            "with all title words",
          ).includes("entity.name.function.title.workflow"),
          `Task title wraps retain title scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          scopesFor(
            parsedTaskTokens.tokens,
            parsedTaskTokens.lines,
            "Additional deletion context",
          ).includes("meta.multiline.block.workflow"),
          `Task block wraps retain block scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          scopesFor(
            parsedTaskTokens.tokens,
            parsedTaskTokens.lines,
            "A second deletion paragraph",
          ).includes("meta.multiline.block.workflow"),
          "blank lines keep the parser-produced deletion paragraph in its block scope",
        );
        assert.ok(
          scopesFor(
            parsedTaskTokens.tokens,
            parsedTaskTokens.lines,
            labels[2],
          ).includes("meta.attribute.workflow"),
          `Task array continuations retain field scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          scopesFor(
            parsedTaskTokens.tokens,
            parsedTaskTokens.lines,
            "]",
          ).includes("punctuation.section.brackets.end.workflow"),
          "parser-produced task arrays retain their closing bracket scope",
        );
      }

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
