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
  "meta.embedded.block.scss": "scss",
  "meta.embedded.block.sql": "sql",
  "meta.embedded.block.markdown": "markdown",
  "meta.embedded.block.diff": "diff",
  "meta.embedded.block.rust": "rust",
  "meta.embedded.block.go": "go",
  "meta.embedded.block.java": "java",
  "meta.embedded.block.c": "c",
  "meta.embedded.block.cpp": "cpp",
  "meta.embedded.block.csharp": "csharp",
  "meta.embedded.block.ruby": "ruby",
  "meta.embedded.block.swift": "swift",
  "meta.embedded.block.lua": "lua",
  "meta.embedded.block.xml": "xml",
  "meta.embedded.block.ini": "ini",
  "meta.embedded.block.dockerfile": "dockerfile",
  "meta.embedded.block.makefile": "makefile",
  "meta.embedded.block.powershell": "powershell",
};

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
  test("registers embedded languages and maps Markdown raw scopes", async () => {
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
    for (const [language, scopeName] of [
      ["code-plan", "source.workflow-plan"],
      ["code-task", "source.workflow-task"],
    ]) {
      const wrapper = manifest.contributes.grammars.find(
        (entry) => entry.language === language,
      );
      assert.ok(wrapper, `${language} grammar is contributed`);
      assert.equal(wrapper.scopeName, scopeName);
      assert.deepEqual(wrapper.embeddedLanguages, embeddedLanguages);
      const wrapperGrammar = JSON.parse(
        await readFile(
          path.join(extension.extensionPath, wrapper.path),
          "utf8",
        ),
      );
      assert.deepEqual(wrapperGrammar.patterns, [
        { include: "source.workflow-artifact" },
      ]);
    }

    assert.ok(
      manifest.contributes.semanticTokenScopes.every(
        ({ scopes }) => !scopes["string.documentation"],
      ),
      "inline code is scoped once, by the grammar's Markdown rule",
    );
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
    assert.ok(JSON.parse(markdownText).repository.raw);
    const workflowGrammar = JSON.parse(workflowText);
    assert.ok(
      !workflowText.includes("text.html.markdown#"),
      "prose Markdown has its own single rule set",
    );
    for (const [embedded, language] of Object.entries(embeddedLanguages)) {
      const rule = workflowGrammar.repository[`fenced-code-${language}`];
      assert.ok(rule, `${language} has a fence rule`);
      const inner = rule.patterns[0];
      assert.equal(inner.contentName, embedded);
      assert.ok(
        paths.has(inner.patterns[0].include),
        `${language} fences embed a grammar VS Code ships (${inner.patterns[0].include})`,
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
      for (const scopeName of [
        "source.workflow-plan",
        "source.workflow-task",
      ]) {
        const wrapper = await registry.loadGrammar(scopeName);
        assert.ok(wrapper, `${scopeName} resolves the shared artifact grammar`);
        const tokens = wrapper.tokenizeLine("spec Wrapper").tokens;
        assert.ok(
          tokens.some(({ scopes }) =>
            scopes.includes("entity.name.identifier.workflow"),
          ),
          `${scopeName} keeps workflow declaration highlighting`,
        );
      }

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

      // Spec prose uses the generic field rule, unlike Plan goals and Task descriptions.
      const nestedFenceLines = [
        "spec NestedFences",
        "status proposed",
        "requirements",
        "    R1 Language blocks",
        "        source Regression fixture.",
        "        must",
        "                TypeScript example:",
        "                ```ts",
        '                const nestedValue: string = "nested";',
        "                ```",
        "                After the block, **bold prose** remains Markdown.",
        "        source Next field retains workflow syntax.",
      ];
      for (const scope of [
        "source.workflow-artifact",
        "source.workflow-plan",
        "source.workflow-task",
      ]) {
        const nestedGrammar = await registry.loadGrammar(scope);
        const nestedTokens = [];
        let nestedState = null;
        for (const line of nestedFenceLines) {
          const result = nestedGrammar.tokenizeLine(line, nestedState);
          nestedState = result.ruleStack;
          nestedTokens.push(result.tokens);
        }
        assert.ok(
          scopesFor(
            nestedTokens,
            nestedFenceLines,
            "const nestedValue",
          ).includes("storage.type.ts"),
          `${scope}: Spec field continuations retain TypeScript highlighting`,
        );
        assert.ok(
          !scopesFor(
            nestedTokens,
            nestedFenceLines,
            "After the block",
          ).includes("meta.embedded.block.typescript"),
          `${scope}: the closing fence restores prose`,
        );
        assert.ok(
          scopesFor(
            nestedTokens,
            nestedFenceLines,
            "source Next field",
          ).includes("string.unquoted.attribute.workflow"),
          `${scope}: following fields retain workflow highlighting`,
        );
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
      const nestedPlanObjectHeading = markerlessLines.findIndex((line) =>
        line.includes("O1  Outcome declaration"),
      );
      assert.notEqual(nestedPlanObjectHeading, -1);
      const nestedPlanObjectId = markerlessTokens[nestedPlanObjectHeading].find(
        ({ startIndex, endIndex }) =>
          markerlessLines[nestedPlanObjectHeading]
            .slice(startIndex, endIndex)
            .includes("O1"),
      );
      assert.ok(nestedPlanObjectId);
      assert.ok(
        nestedPlanObjectId.scopes.includes("entity.name.identifier.workflow"),
        "nested Plan fixture object headings retain stable ID scopes",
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

      const mixedIndentTaskSource = [
        "phase P1",
        "title Mixed field indentation",
        "tasks",
        "    T1",
        "        title First title line",
        "              title continuation",
        "            status open",
        "                priority high",
        "                labels [first,",
        "                       second]",
        "",
      ].join("\n");
      const mixedIndentWithSibling = [
        ...mixedIndentTaskSource.trimEnd().split("\n"),
        "    T2",
        "        status open",
        "            title Second task title",
        "                priority high",
        "",
      ].join("\n");
      const mixedIndentTokenizations = [
        [
          "parser-valid mixed-indent input",
          tokenizeWorkflow(mixedIndentTaskSource),
        ],
        [
          "parser-valid sibling task with a more-indented title",
          tokenizeWorkflow(mixedIndentWithSibling),
        ],
        [
          "formatter output from mixed-indent input",
          tokenizeWorkflow(
            formatPhaseTasks(
              mixedIndentTaskSource,
              "wiki/tasks/MixedIndent/P1.task",
            ),
          ),
        ],
        [
          "formatter output with a sibling task declaration",
          tokenizeWorkflow(
            formatPhaseTasks(
              mixedIndentWithSibling,
              "wiki/tasks/MixedIndent/P1.task",
            ),
          ),
        ],
      ];
      for (const [caseName, mixedIndentTokens] of mixedIndentTokenizations) {
        const scopesOnLine = (needle) => {
          const linePattern =
            needle instanceof RegExp
              ? needle
              : new RegExp(
                  needle
                    .split(/\s+/)
                    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                    .join("\\s+"),
                );
          const lineIndex = mixedIndentTokens.lines.findIndex((line) =>
            linePattern.test(line),
          );
          assert.notEqual(lineIndex, -1, `${caseName} contains ${needle}`);
          return mixedIndentTokens.tokens[lineIndex].flatMap(
            ({ scopes }) => scopes,
          );
        };
        assert.ok(
          scopesOnLine("title continuation").includes(
            "entity.name.function.title.workflow",
          ),
          `${caseName} keeps title scope when continuation prose begins with the schema key title`,
        );
        for (const [fieldLine, fieldPattern] of [
          ["status open", /^\s*status\s+open(?:\s|$)/],
          ["priority high", /^\s*priority\s+high(?:\s|$)/],
          ["labels [first,", /^\s*labels\s+\[first,/],
        ]) {
          const scopes = scopesOnLine(fieldPattern);
          assert.ok(
            scopes.includes("meta.attribute.workflow"),
            `${caseName} scopes the sibling ${fieldLine.split(" ")[0]} field`,
          );
          assert.ok(
            !scopes.includes("entity.name.function.title.workflow"),
            `${caseName} does not inherit title scope on ${fieldLine}`,
          );
        }
        assert.ok(
          scopesOnLine("labels [first,").includes(
            "punctuation.section.brackets.begin.workflow",
          ),
          `${caseName} retains the labels array opening scope`,
        );
        assert.ok(
          scopesOnLine("second]").includes(
            "punctuation.section.brackets.end.workflow",
          ),
          `${caseName} retains the labels array closing scope`,
        );
        if (caseName.includes("sibling task")) {
          assert.ok(
            scopesOnLine("T2").includes("entity.name.identifier.workflow"),
            "a sibling task declaration keeps its identifier scope",
          );
          assert.ok(
            !scopesOnLine("T2").includes("entity.name.function.title.workflow"),
            "a sibling task declaration does not inherit the previous title scope",
          );
          const laterTitleScopes = scopesOnLine(
            /^\s*title\s+Second task title(?:\s|$)/,
          );
          assert.ok(
            laterTitleScopes.includes("meta.attribute.workflow"),
            "a more-indented title after status starts its own field scope",
          );
          assert.ok(
            laterTitleScopes.includes("entity.name.function.title.workflow"),
            "a more-indented title after status gets its title scope",
          );
          assert.ok(
            !laterTitleScopes.includes("constant.language.status.workflow"),
            "a more-indented title after status does not inherit the status value scope",
          );
        }
      }

      const specInput = await readFile(
        path.join(
          repositoryRoot,
          "test/fixtures/expected/qualified-references.spec",
        ),
        "utf8",
      );
      const longSpecInput = specInput
        .replace(
          "the requirements introduce stable local declaration IDs",
          `the requirements introduce stable local declaration IDs and preserve every authored observation across formatter-created continuation lines ${"additional prose remains live @R1 with **bold** and `inline-code` ".repeat(3)}`,
        )
        .replace(
          "must    references to those declarations retain their spec qualifier",
          `must    references to those declarations retain their spec qualifier\n                An authored Spec field break references @R1 and **spec-hard**.`,
        );
      assert.ok(
        longSpecInput.includes("An authored Spec field break"),
        "the Spec fixture receives an authored field continuation",
      );
      for (const indentationWidth of [2, 4]) {
        const parsedSpecOutput = formatSpec(longSpecInput, undefined, {
          indentationWidth,
        });
        const parsedSpecTokens = tokenizeWorkflow(parsedSpecOutput);
        const continuationLine = parsedSpecTokens.lines.findIndex((line) =>
          line.includes("additional prose remains live"),
        );
        assert.notEqual(continuationLine, -1);
        const continuationTokens = parsedSpecTokens.tokens[continuationLine];
        assert.ok(continuationTokens);
        const specContinuation = continuationTokens.flatMap(
          ({ scopes }) => scopes,
        );
        assert.ok(
          specContinuation.includes("meta.attribute.workflow"),
          `Spec parser-produced field wraps retain their field scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          !specContinuation.includes("string.unquoted.attribute.workflow"),
          "Spec parser-produced prose keeps the editor foreground",
        );
        const referenceLine = parsedSpecTokens.lines.findIndex(
          (line, index) => index >= continuationLine && line.includes("@R1"),
        );
        assert.notEqual(referenceLine, -1);
        const referenceTokens = parsedSpecTokens.tokens[referenceLine];
        assert.ok(referenceTokens);
        assert.ok(
          referenceTokens.some(({ scopes }) =>
            scopes.includes("variable.other.reference.workflow"),
          ),
          `Spec parser-produced continuation references keep their scope at ${indentationWidth}-space indentation`,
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
        const hardBreakLine = parsedSpecTokens.lines.findIndex((line) =>
          line.includes("An authored Spec field break"),
        );
        assert.notEqual(hardBreakLine, -1);
        const hardBreakScopes = parsedSpecTokens.tokens[hardBreakLine].flatMap(
          ({ scopes }) => scopes,
        );
        assert.ok(
          hardBreakScopes.includes("meta.attribute.workflow"),
          `Spec authored hard breaks retain their field scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          hardBreakScopes.includes("variable.other.reference.workflow"),
          "Spec authored hard breaks retain reference scope",
        );
        assert.ok(
          hardBreakScopes.includes("markup.bold.markdown"),
          "Spec authored hard breaks retain Markdown emphasis",
        );
      }

      for (const spaceCount of [80, 300]) {
        const overflowValue = `${"x".repeat(83)}${" ".repeat(spaceCount)}tail @R1 with **overflow-bold**`;
        const overflowInput = specInput.replace(
          "the requirements introduce stable local declaration IDs",
          overflowValue,
        );
        assert.ok(
          overflowInput.includes("tail @R1 with **overflow-bold**"),
          `the ${spaceCount}-space fixture contains resumed reference prose`,
        );
        for (const indentationWidth of [2, 4]) {
          const overflowOutput = formatSpec(overflowInput, undefined, {
            indentationWidth,
          });
          const overflowTokens = tokenizeWorkflow(overflowOutput);
          const valueLine = overflowTokens.lines.findIndex((line) =>
            line.includes("x".repeat(40)),
          );
          assert.notEqual(valueLine, -1);
          const valueColumn = /^ *source\s+/.exec(
            overflowTokens.lines[valueLine],
          )?.[0].length;
          assert.ok(valueColumn !== undefined);
          const tailLine = overflowTokens.lines.findIndex((line) =>
            line.includes("tail @R1 with **overflow-bold**"),
          );
          assert.notEqual(tailLine, -1);
          assert.equal(
            /^ */.exec(overflowTokens.lines[tailLine])[0].length,
            valueColumn,
            `the ${spaceCount}-space tail resumes at its value column for indentation width ${indentationWidth}`,
          );
          const overflowRows = overflowTokens.lines
            .map((line, index) => ({ line, index }))
            .filter(
              ({ line, index }) =>
                index > valueLine &&
                index < tailLine &&
                line.length > 0 &&
                /^ *$/.test(line),
            );
          assert.ok(
            overflowRows.length > 0,
            `the ${spaceCount}-space value emits whitespace-only overflow rows at indentation width ${indentationWidth}`,
          );
          for (const { index } of overflowRows) {
            const rowScopes = overflowTokens.tokens[index].flatMap(
              ({ scopes }) => scopes,
            );
            assert.ok(
              rowScopes.includes("meta.attribute.workflow"),
              `whitespace-only rows retain the Spec field scope at indentation width ${indentationWidth}`,
            );
          }
          const tailScopes = overflowTokens.tokens[tailLine].flatMap(
            ({ scopes }) => scopes,
          );
          assert.ok(
            tailScopes.includes("meta.attribute.workflow"),
            `resumed Spec text retains its field scope at indentation width ${indentationWidth}`,
          );
          assert.ok(
            overflowTokens.tokens[tailLine].some(({ scopes }) =>
              scopes.includes("variable.other.reference.workflow"),
            ),
            `resumed @R1 retains reference scope at indentation width ${indentationWidth}`,
          );
          assert.ok(
            overflowTokens.tokens[tailLine].some(({ scopes }) =>
              scopes.includes("markup.bold.markdown"),
            ),
            `resumed Markdown emphasis retains its scope at indentation width ${indentationWidth}`,
          );
        }
      }

      const specLongToken = "s".repeat(120);
      const tokenSplitSpecInput = specInput.replace(
        "references to those declarations retain their spec qualifier",
        `an unbroken token ${specLongToken} @R1 with **split-token-bold**`,
      );
      const coverageReferences = Array.from({ length: 24 }, () => "@T1");
      const wrappedCoverageInput = specInput.replace(
        "proven_by [@T1]",
        `proven_by [${coverageReferences.join(", ")}]`,
      );
      for (const indentationWidth of [2, 4]) {
        const tokenSplitSpecOutput = formatSpec(
          tokenSplitSpecInput,
          undefined,
          { indentationWidth },
        );
        const tokenSplitSpecTokens = tokenizeWorkflow(tokenSplitSpecOutput);
        const mustHeader = tokenSplitSpecTokens.lines.find((line) =>
          /^ *must\s+/.test(line),
        );
        assert.ok(mustHeader, "the long-token fixture retains its must field");
        const valueColumn = /^ *must\s+/.exec(mustHeader)[0].length;
        const splitReferenceLine = tokenSplitSpecTokens.lines.findIndex(
          (line) => line.includes("@R1 with **split-token-bold**"),
        );
        assert.notEqual(splitReferenceLine, -1);
        const splitReferenceIndent = /^ */.exec(
          tokenSplitSpecTokens.lines[splitReferenceLine],
        )[0].length;
        assert.equal(
          splitReferenceIndent,
          valueColumn + 1,
          `Spec hard-token wraps move the final continuation one column deeper at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          tokenSplitSpecTokens.tokens[splitReferenceLine].some(({ scopes }) =>
            scopes.includes("variable.other.reference.workflow"),
          ),
          `Spec hard-token continuations retain reference scopes at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          scopesFor(
            tokenSplitSpecTokens.tokens,
            tokenSplitSpecTokens.lines,
            "split-token-bold",
          ).includes("markup.bold.markdown"),
          "Spec hard-token continuations retain Markdown emphasis",
        );

        const wrappedCoverageOutput = formatSpec(
          wrappedCoverageInput,
          undefined,
          { indentationWidth },
        );
        const wrappedCoverageTokens = tokenizeWorkflow(wrappedCoverageOutput);
        const provenByHeader = wrappedCoverageTokens.lines.findIndex((line) =>
          line.includes("proven_by"),
        );
        assert.notEqual(provenByHeader, -1);
        assert.ok(
          wrappedCoverageTokens.tokens[provenByHeader].some(({ scopes }) =>
            scopes.includes("punctuation.section.brackets.begin.workflow"),
          ),
          "wrapped coverage arrays retain their opening bracket scope",
        );
        const wrappedArrayItem = wrappedCoverageTokens.lines.findIndex(
          (line, index) => index > provenByHeader && /^\s+@T1,/.test(line),
        );
        assert.notEqual(wrappedArrayItem, -1);
        const wrappedArrayItemTokens =
          wrappedCoverageTokens.tokens[wrappedArrayItem];
        assert.ok(
          wrappedArrayItemTokens.some(({ scopes }) =>
            scopes.includes("meta.attribute.workflow"),
          ),
          `coverage array continuation keeps its field scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          wrappedArrayItemTokens.some(({ scopes }) =>
            scopes.includes("variable.other.reference.workflow"),
          ),
          `coverage array continuation references retain their scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          wrappedArrayItemTokens.some(({ scopes }) =>
            scopes.includes("punctuation.separator.sequence.workflow"),
          ),
          "coverage array continuation commas retain their array scope",
        );
        const coverageClose = wrappedCoverageTokens.lines.findIndex(
          (line, index) => index > wrappedArrayItem && line.trim() === "]",
        );
        assert.notEqual(coverageClose, -1);
        assert.ok(
          wrappedCoverageTokens.tokens[coverageClose].some(({ scopes }) =>
            scopes.includes("punctuation.section.brackets.end.workflow"),
          ),
          "wrapped coverage arrays retain their closing bracket scope",
        );
      }

      const planInput = await readFile(
        path.join(
          repositoryRoot,
          "test/fixtures/cli/input/repair-cleanup-repository/wiki/plans/Workflow.plan",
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
          `Keep referenced tombstones valid while preserving parser-created multiline prose and all of its words. ${"Additional plan text follows the value indentation for syntax highlighting. ".repeat(3).trimEnd()}\\\n    An authored hard Plan line references @plan.Workflow.O1 and **plan-hard**.\n\n        A second paragraph remains inside the plan goal.`,
        );
      assert.ok(
        longPlanInput.includes("An authored hard Plan line"),
        "the Plan fixture receives an authored block continuation",
      );
      for (const indentationWidth of [2, 4]) {
        const parsedPlanOutput = formatPlan(
          longPlanInput,
          "wiki/plans/Workflow.plan",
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
        const hardBreakLine = parsedPlanTokens.lines.findIndex((line) =>
          line.includes("An authored hard Plan line"),
        );
        assert.notEqual(hardBreakLine, -1);
        const hardBreakScopes = parsedPlanTokens.tokens[hardBreakLine].flatMap(
          ({ scopes }) => scopes,
        );
        assert.ok(
          hardBreakScopes.includes("meta.multiline.block.workflow"),
          `Plan authored hard breaks retain block scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          hardBreakScopes.includes("variable.other.reference.workflow"),
          "Plan authored hard breaks retain reference scope",
        );
        assert.ok(
          hardBreakScopes.includes("markup.bold.markdown"),
          "Plan authored hard breaks retain Markdown emphasis",
        );
      }

      const planObjectCases = [
        ["outcomes", "O1", "Outcome"],
        ["outcomes", "O12", "Outcome Twelve"],
        ["outcomes", "O100", "Outcome One Hundred"],
        ["decisions", "D1", "Decision"],
        ["constraints", "C1", "Constraint"],
        ["questions", "Q1", "Question"],
      ];
      const sameIndentBodyProse =
        "Additional same-indent body prose keeps the description readable. "
          .repeat(3)
          .trimEnd();
      for (const indentationWidth of [2, 4]) {
        const bodyIndent = indentationWidth * 2;
        const descriptionToken = `${"b".repeat(120 - bodyIndent)}title${"b".repeat(24)}`;
        const longPlanObjects = [
          ...new Set(planObjectCases.map(([section]) => section)),
        ]
          .map((section) => {
            const objects = planObjectCases
              .filter(([objectSection]) => objectSection === section)
              .map(([, id, label]) => {
                const title = `A **first-${id}** ${label.toLowerCase()} title mentions @plan.Workflow.${id} and keeps its semantic scope through formatter wraps ${"with descriptive words ".repeat(5)}and finishes with **bold-${id}** and @plan.Workflow.${id}`;
                const description = `${label} description remains a body block. ${sameIndentBodyProse}\n        ${descriptionToken} @plan.Workflow.${id} with **body-${id}**.`;
                return `    ${id}  ${title}\n        ${description}`;
              });
            return `${section}\n${objects.join("\n")}`;
          })
          .join("\n");
        const planWithWrappedObjects = planInput.replace(
          "outcomes\n    O1  Cleanup preserves live references.",
          longPlanObjects,
        );
        const wrappedObjectsOutput = formatPlan(
          planWithWrappedObjects,
          "wiki/plans/Workflow.plan",
          { indentationWidth },
        );
        const wrappedObjectsTokens = tokenizeWorkflow(wrappedObjectsOutput);
        for (const [, id, label] of planObjectCases) {
          const objectHeading = wrappedObjectsTokens.lines.findIndex((line) =>
            new RegExp(`^ {${indentationWidth}}${id}  `).test(line),
          );
          assert.notEqual(objectHeading, -1);
          const headingScopes = wrappedObjectsTokens.tokens[
            objectHeading
          ].flatMap(({ scopes }) => scopes);
          assert.ok(
            headingScopes.includes("entity.name.identifier.workflow"),
            `${id} declaration keeps its identifier scope`,
          );
          assert.ok(
            headingScopes.includes("entity.name.function.title.workflow"),
            `${id} declaration keeps its title value scope`,
          );
          assert.ok(
            headingScopes.includes("markup.bold.markdown"),
            `${id} first-line title emphasis is scoped before wrapping`,
          );
          assert.ok(
            headingScopes.includes("variable.other.reference.workflow"),
            `${id} first-line title reference is scoped before wrapping`,
          );
          const titleLine = wrappedObjectsTokens.lines.findIndex((line) =>
            line.includes(`bold-${id}`),
          );
          assert.notEqual(titleLine, -1);
          const bodyLine = wrappedObjectsTokens.lines.findIndex((line) =>
            line.includes(`${label} description remains a body block.`),
          );
          assert.notEqual(bodyLine, -1);
          const titleValueColumn = indentationWidth + id.length + 2;
          const titleContinuationIndent =
            titleValueColumn === bodyIndent ? bodyIndent + 1 : titleValueColumn;
          assert.equal(
            /^ */.exec(wrappedObjectsTokens.lines[titleLine])[0].length,
            titleContinuationIndent,
            `${id} title continuations use the distinct formatter column at ${indentationWidth}-space indentation`,
          );
          const titleScopes = wrappedObjectsTokens.tokens[titleLine].flatMap(
            ({ scopes }) => scopes,
          );
          assert.ok(
            titleScopes.includes("entity.name.function.title.workflow"),
            `${id} title continuation retains title scope`,
          );
          assert.ok(
            titleScopes.includes("markup.bold.markdown"),
            `${id} title continuation retains Markdown emphasis`,
          );
          const titleReferenceLine = wrappedObjectsTokens.lines.findIndex(
            (line, index) =>
              index >= titleLine &&
              index < bodyLine &&
              line.includes(`@plan.Workflow.${id}`),
          );
          assert.notEqual(titleReferenceLine, -1);
          const titleReferenceScopes = wrappedObjectsTokens.tokens[
            titleReferenceLine
          ].flatMap(({ scopes }) => scopes);
          assert.ok(
            titleReferenceScopes.includes(
              "entity.name.function.title.workflow",
            ),
            `${id} continuation reference remains title-scoped`,
          );
          assert.ok(
            titleReferenceScopes.includes("variable.other.reference.workflow"),
            `${id} title continuation retains reference scope`,
          );
          assert.equal(
            /^ */.exec(wrappedObjectsTokens.lines[bodyLine])[0].length,
            bodyIndent,
            `${id} description stays at the body column`,
          );
          const bodyScopes = wrappedObjectsTokens.tokens[bodyLine].flatMap(
            ({ scopes }) => scopes,
          );
          assert.ok(
            bodyScopes.includes("meta.multiline.block.workflow"),
            `${id} description keeps block scope`,
          );
          assert.ok(
            !bodyScopes.includes("entity.name.function.title.workflow"),
            `${id} description is not mis-scoped as title text`,
          );
          const softBodyContinuation = wrappedObjectsTokens.lines.findIndex(
            (line, index) =>
              index > bodyLine &&
              line.includes("Additional same-indent body prose"),
          );
          assert.notEqual(softBodyContinuation, -1);
          assert.equal(
            /^ */.exec(wrappedObjectsTokens.lines[softBodyContinuation])[0]
              .length,
            bodyIndent,
            `${id} soft-wrapped description keeps the body column`,
          );
          const softBodyScopes = wrappedObjectsTokens.tokens[
            softBodyContinuation
          ].flatMap(({ scopes }) => scopes);
          assert.ok(
            softBodyScopes.includes("meta.multiline.block.workflow"),
            `${id} same-indent description wrap keeps block scope`,
          );
          assert.ok(
            !softBodyScopes.includes("entity.name.function.title.workflow"),
            `${id} same-indent description wrap is not title-scoped`,
          );
          const bodyContinuation = wrappedObjectsTokens.lines.findIndex(
            (line) =>
              line.includes(`@plan.Workflow.${id} with **body-${id}**.`),
          );
          assert.notEqual(bodyContinuation, -1);
          assert.equal(
            /^ */.exec(wrappedObjectsTokens.lines[bodyContinuation])[0].length,
            bodyIndent + 1,
            `${id} hard-token body wraps move one column deeper at ${indentationWidth}-space indentation`,
          );
          assert.ok(
            wrappedObjectsTokens.lines[bodyContinuation]
              .slice(bodyIndent + 1)
              .startsWith("title"),
            `${id} deeper body continuation beginning with title stays prose`,
          );
          const bodyContinuationScopes = wrappedObjectsTokens.tokens[
            bodyContinuation
          ].flatMap(({ scopes }) => scopes);
          assert.ok(
            bodyContinuationScopes.includes("meta.multiline.block.workflow"),
            `${id} hard-token body continuation keeps block scope`,
          );
          assert.ok(
            bodyContinuationScopes.includes(
              "variable.other.reference.workflow",
            ),
            `${id} hard-token body continuation keeps reference scope`,
          );
          assert.ok(
            bodyContinuationScopes.includes("markup.bold.markdown"),
            `${id} hard-token body continuation keeps Markdown emphasis`,
          );
          assert.ok(
            !bodyContinuationScopes.includes(
              "entity.name.function.title.workflow",
            ),
            `${id} hard-token body continuation is not title-scoped`,
          );
        }
      }

      const planTitleLongToken = "u".repeat(130);
      const planWithHardSplitTitle = planInput.replace(
        "outcomes\n    O1  Cleanup preserves live references.",
        `outcomes\n    O1  ${planTitleLongToken} **split-bold** @plan.Workflow.O1`,
      );
      for (const indentationWidth of [2, 4]) {
        const hardSplitPlanOutput = formatPlan(
          planWithHardSplitTitle,
          "wiki/plans/Workflow.plan",
          { indentationWidth },
        );
        const hardSplitPlanTokens = tokenizeWorkflow(hardSplitPlanOutput);
        const titleContinuation = hardSplitPlanTokens.lines.findIndex((line) =>
          line.includes("split-bold"),
        );
        assert.notEqual(titleContinuation, -1);
        assert.equal(
          /^ */.exec(hardSplitPlanTokens.lines[titleContinuation])[0].length,
          indentationWidth === 2 ? 7 : 10,
          `O1 hard-token title wraps use the deeper title column at ${indentationWidth}-space indentation`,
        );
        const continuationScopes = hardSplitPlanTokens.tokens[
          titleContinuation
        ].flatMap(({ scopes }) => scopes);
        assert.ok(
          continuationScopes.includes("entity.name.function.title.workflow"),
          `O1 hard-token title continuation keeps title scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          continuationScopes.includes("markup.bold.markdown"),
          "O1 hard-token title continuation keeps Markdown emphasis",
        );
        assert.ok(
          continuationScopes.includes("variable.other.reference.workflow"),
          "O1 hard-token title continuation keeps its reference scope",
        );
      }

      const taskInput = await readFile(
        path.join(
          repositoryRoot,
          "test/fixtures/cli/input/repair-cleanup-repository/wiki/tasks/Demo/P1.task",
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
          `It has no incoming references, and its full deletion explanation remains readable after wrapping. ${"Additional deletion context follows the aligned value column. ".repeat(2).trimEnd()}\n                An authored hard Task line references @task.Demo.T2 and **task-hard**.\n\n                A second deletion paragraph remains in this block.`,
        );
      assert.ok(
        longTaskInput.includes("An authored hard Task line"),
        "the Task fixture receives an authored deletion continuation",
      );
      const taskLongToken = "t".repeat(120);
      const tokenSplitTaskInput = taskInput.replace(
        "It has no incoming references.",
        `It has no incoming references ${taskLongToken} @T2 with **task-split-bold**.`,
      );
      for (const indentationWidth of [2, 4]) {
        const parsedTaskOutput = formatPhaseTasks(
          longTaskInput,
          "wiki/tasks/Demo/P1.task",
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
        const hardBreakLine = parsedTaskTokens.lines.findIndex((line) =>
          line.includes("An authored hard Task line"),
        );
        assert.notEqual(hardBreakLine, -1);
        const hardBreakScopes = parsedTaskTokens.tokens[hardBreakLine].flatMap(
          ({ scopes }) => scopes,
        );
        assert.ok(
          hardBreakScopes.includes("meta.multiline.block.workflow"),
          `Task authored hard breaks retain block scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          hardBreakScopes.includes("variable.other.reference.workflow"),
          "Task authored hard breaks retain reference scope",
        );
        assert.ok(
          hardBreakScopes.includes("markup.bold.markdown"),
          "Task authored hard breaks retain Markdown emphasis",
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

        const tokenSplitTaskOutput = formatPhaseTasks(
          tokenSplitTaskInput,
          "wiki/tasks/Demo/P1.task",
          { indentationWidth },
        );
        const tokenSplitTaskTokens = tokenizeWorkflow(tokenSplitTaskOutput);
        const taskReferenceLine = tokenSplitTaskTokens.lines.findIndex((line) =>
          line.includes("@T2 with **task-split-bold**"),
        );
        assert.notEqual(taskReferenceLine, -1);
        const taskBlockStart = tokenSplitTaskTokens.lines.findIndex((line) =>
          /^ *It has no incoming references/.test(line),
        );
        assert.notEqual(taskBlockStart, -1);
        const blockIndent = /^ */.exec(
          tokenSplitTaskTokens.lines[taskBlockStart],
        )[0].length;
        const taskReferenceIndent = /^ */.exec(
          tokenSplitTaskTokens.lines[taskReferenceLine],
        )[0].length;
        assert.equal(
          taskReferenceIndent,
          blockIndent + 1,
          `Task hard-token wraps move the final continuation one column deeper at ${indentationWidth}-space indentation`,
        );
        const taskReferenceScopes = tokenSplitTaskTokens.tokens[
          taskReferenceLine
        ].flatMap(({ scopes }) => scopes);
        assert.ok(
          taskReferenceScopes.includes("meta.multiline.block.workflow"),
          `Task hard-token continuation retains its block scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          taskReferenceScopes.includes("variable.other.reference.workflow"),
          `Task hard-token continuation retains its reference scope at ${indentationWidth}-space indentation`,
        );
        assert.ok(
          taskReferenceScopes.includes("markup.bold.markdown"),
          "Task hard-token continuation retains Markdown emphasis",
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
