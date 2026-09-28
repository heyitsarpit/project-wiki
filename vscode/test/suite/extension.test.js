import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

import * as vscode from "vscode";

function definitionUriString(definition) {
  return (
    "targetUri" in definition ? definition.targetUri : definition.uri
  ).toString();
}

const { parseRawGrammar, Registry } = createRequire(import.meta.url)(
  "vscode-textmate",
);
const oniguruma = createRequire(import.meta.url)("vscode-oniguruma");

function grammarPathForScope(extension, scopeName) {
  const grammar = extension.packageJSON.contributes.grammars.find(
    (contribution) => contribution.scopeName === scopeName,
  );
  assert.ok(grammar, `extension contributes ${scopeName}`);
  return path.join(extension.extensionPath, grammar.path);
}

async function createOnigLib(repositoryRoot) {
  const wasm = await readFile(
    path.join(
      repositoryRoot,
      "node_modules/vscode-oniguruma/release/onig.wasm",
    ),
  );
  const wasmBytes = wasm.buffer.slice(
    wasm.byteOffset,
    wasm.byteOffset + wasm.byteLength,
  );
  await oniguruma.loadWASM(wasmBytes);
  return {
    createOnigScanner: oniguruma.createOnigScanner,
    createOnigString: oniguruma.createOnigString,
  };
}

suite("Workflow language support", () => {
  test("normalizes Location and LocationLink URI values", () => {
    const uri = vscode.Uri.file(path.join(process.cwd(), "definition.spec"));
    const expected = uri.toString();

    assert.equal(definitionUriString({ targetUri: uri }), expected);
    assert.equal(definitionUriString({ uri }), expected);
  });

  test("activates and navigates an indexed @spec reference to its declaration", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(
      extension,
      "extension is installed in the Extension Development Host",
    );
    await extension.activate();

    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "fixture repository is the active workspace");
    const documentPath = path.join(workspace.uri.fsPath, "specs/z/Shared.spec");
    const document = await vscode.workspace.openTextDocument(documentPath);
    assert.equal(document.languageId, "code-spec");
    await vscode.window.showTextDocument(document);

    const referenceLine = document.lineAt(
      document
        .getText()
        .split(/\r?\n/)
        .findIndex((line) => line.includes("@spec.AlphaSpec.R1")),
    );
    const referenceCharacter =
      referenceLine.text.indexOf("@spec.AlphaSpec.R1") + 10;
    const definitions = await vscode.commands.executeCommand(
      "vscode.executeDefinitionProvider",
      document.uri,
      new vscode.Position(referenceLine.lineNumber, referenceCharacter),
    );

    assert.ok(Array.isArray(definitions) && definitions.length === 1);
    const definition = definitions[0];
    const targetUri = definitionUriString(definition);
    const targetRange =
      "targetSelectionRange" in definition
        ? definition.targetSelectionRange
        : definition.range;
    assert.equal(
      targetUri,
      vscode.Uri.file(
        path.join(workspace.uri.fsPath, "specs/a/Shared.spec"),
      ).toString(),
    );
    assert.equal(targetRange.start.line, 17);
    assert.equal(targetRange.start.character, 4);
    assert.equal(targetRange.end.character, 6);
  });

  test("sends unsaved spec.index edits to the server without parsing the index as an artifact", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(
      extension,
      "extension is installed in the Extension Development Host",
    );
    const extensionApi = await extension.activate();

    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "fixture repository is the active workspace");
    const indexUri = vscode.Uri.joinPath(workspace.uri, "spec.index");

    const source = await vscode.workspace.openTextDocument(
      vscode.Uri.joinPath(workspace.uri, "specs/z/Shared.spec"),
    );
    await vscode.window.showTextDocument(source);
    const reference = "@spec.AlphaSpec.R1";
    const referenceLine = source.lineAt(
      source
        .getText()
        .split(/\r?\n/)
        .findIndex((line) => line.includes(reference)),
    );
    const position = new vscode.Position(
      referenceLine.lineNumber,
      referenceLine.text.indexOf(reference) + 10,
    );
    const initialDefinitions = await vscode.commands.executeCommand(
      "vscode.executeDefinitionProvider",
      source.uri,
      position,
    );
    assert.ok(
      Array.isArray(initialDefinitions) && initialDefinitions.length === 1,
    );

    const indexDocument = await vscode.workspace.openTextDocument(indexUri);
    assert.equal(indexDocument.languageId, "workflow-index");
    const edit = new vscode.WorkspaceEdit();
    edit.delete(
      indexUri,
      new vscode.Range(new vscode.Position(0, 0), new vscode.Position(1, 0)),
    );
    assert.equal(await vscode.workspace.applyEdit(edit), true);

    let definitions;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      definitions = await vscode.commands.executeCommand(
        "vscode.executeDefinitionProvider",
        source.uri,
        position,
      );
      if (!definitions || definitions.length === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    assert.ok(!definitions || definitions.length === 0);
    assert.equal(
      new TextDecoder().decode(await vscode.workspace.fs.readFile(indexUri)),
      "specs/a/Shared.spec\nspecs/z/Shared.spec\n",
      "the server resolves from the unsaved index buffer",
    );

    const restartLanguageServer = extensionApi?.restartLanguageServerForTesting;
    assert.equal(typeof restartLanguageServer, "function");
    await restartLanguageServer();
    const definitionsAfterRestart = await vscode.commands.executeCommand(
      "vscode.executeDefinitionProvider",
      source.uri,
      position,
    );
    assert.ok(
      !definitionsAfterRestart || definitionsAfterRestart.length === 0,
      "the running server receives the still-open unsaved index after restart",
    );
  });

  test("navigates local references from their shared analysis and exact targets", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(
      extension,
      "extension is installed in the Extension Development Host",
    );
    await extension.activate();

    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "fixture repository is the active workspace");
    const root = workspace.uri;
    const taskUri = vscode.Uri.joinPath(
      root,
      "workflow/tasks/RebuildWorkflow/P9.task",
    );
    const planUri = vscode.Uri.joinPath(
      root,
      "workflow/plans/NavigationPlan.plan",
    );
    const specUri = vscode.Uri.joinPath(root, "specs/m/LocalNavigation.spec");
    const specDirectoryUri = vscode.Uri.joinPath(root, "specs/m");
    const indexUri = vscode.Uri.joinPath(root, "spec.index");
    const originalIndex = await vscode.workspace.fs.readFile(indexUri);
    const indexDocument = await vscode.workspace.openTextDocument(indexUri);
    const originalIndexBuffer = indexDocument.getText();
    const taskSource = [
      "phase P9",
      "    title Local navigation",
      "    tasks",
      "        T1",
      "            title Local target",
      "            status open",
      "            priority low",
      "        T2",
      "            title Reference source",
      "            status open",
      "            priority low",
      "            parent [@T1]",
      "            blocked_by [@T1A, @task.RebuildWorkflow.T1]",
      "            derives_from [@plan.NavigationPlan.D2]",
      "",
    ].join("\n");
    const planSource = [
      "plan NavigationPlan",
      "    title Navigation target",
      "    status active",
      "    goal",
      "        Provide an exact declaration target.",
      "    decisions",
      "        D2  Retain exact identifier ranges",
      "",
    ].join("\n");
    const specSource = [
      "spec LocalNavigation",
      "status proposed",
      "basis inferred",
      "location tests",
      "requirements",
      "    R1 First requirement",
      "        source first evidence",
      "        must preserve the first behavior",
      "    R2 Second requirement",
      "        source second evidence",
      "        must supersede the first requirement",
      "        supersedes [@R1]",
      "",
    ].join("\n");

    try {
      await vscode.workspace.fs.createDirectory(specDirectoryUri);
      await vscode.workspace.fs.writeFile(
        taskUri,
        new TextEncoder().encode(taskSource),
      );
      await vscode.workspace.fs.writeFile(
        planUri,
        new TextEncoder().encode(planSource),
      );
      await vscode.workspace.fs.writeFile(
        specUri,
        new TextEncoder().encode(specSource),
      );
      const indexedPaths = [
        ...new TextDecoder()
          .decode(originalIndex)
          .split(/\r?\n/)
          .filter(Boolean),
        "specs/m/LocalNavigation.spec",
      ].sort();
      const updatedIndex = `${indexedPaths.join("\n")}\n`;
      await vscode.workspace.fs.writeFile(
        indexUri,
        new TextEncoder().encode(updatedIndex),
      );
      const indexEdit = new vscode.WorkspaceEdit();
      indexEdit.replace(
        indexUri,
        new vscode.Range(
          new vscode.Position(0, 0),
          indexDocument.lineAt(indexDocument.lineCount - 1)
            .rangeIncludingLineBreak.end,
        ),
        updatedIndex,
      );
      assert.equal(await vscode.workspace.applyEdit(indexEdit), true);

      const taskDocument = await vscode.workspace.openTextDocument(taskUri);
      const specDocument = await vscode.workspace.openTextDocument(specUri);
      await vscode.window.showTextDocument(taskDocument);

      const positionFor = (document, lineText, reference, offset = 0) => {
        const lines = document.getText().split(/\r?\n/);
        const line = lines.findIndex((value) => value.includes(lineText));
        assert.ok(line >= 0, `expected source line containing ${lineText}`);
        const character = lines[line].indexOf(reference);
        assert.ok(character >= 0, `expected reference ${reference}`);
        return new vscode.Position(line, character + offset);
      };
      const assertDefinition = async (
        document,
        lineText,
        reference,
        offset,
        targetUri,
        targetLine,
        startCharacter,
        endCharacter,
      ) => {
        let definitions;
        for (let attempt = 0; attempt < 40; attempt += 1) {
          definitions = await vscode.commands.executeCommand(
            "vscode.executeDefinitionProvider",
            document.uri,
            positionFor(document, lineText, reference, offset),
          );
          if (Array.isArray(definitions) && definitions.length === 1) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.ok(Array.isArray(definitions) && definitions.length === 1);
        const definition = definitions[0];
        const actualUri = definitionUriString(definition);
        const actualRange =
          "targetSelectionRange" in definition
            ? definition.targetSelectionRange
            : definition.range;
        assert.equal(actualUri, targetUri.toString());
        assert.equal(actualRange.start.line, targetLine);
        assert.equal(actualRange.start.character, startCharacter);
        assert.equal(actualRange.end.line, targetLine);
        assert.equal(actualRange.end.character, endCharacter);
      };

      for (let offset = 0; offset < "@T1".length; offset += 1) {
        await assertDefinition(
          taskDocument,
          "parent [@T1]",
          "@T1",
          offset,
          taskUri,
          3,
          8,
          10,
        );
      }
      await assertDefinition(
        taskDocument,
        "blocked_by [@T1A",
        "@task.RebuildWorkflow.T1",
        0,
        taskUri,
        3,
        8,
        10,
      );
      const unresolvedLocal = await vscode.commands.executeCommand(
        "vscode.executeDefinitionProvider",
        taskDocument.uri,
        positionFor(taskDocument, "blocked_by [@T1A", "@T1A"),
      );
      assert.ok(
        !unresolvedLocal || unresolvedLocal.length === 0,
        "bare @T1A must not jump to the declaration in P1.task",
      );

      const planReference = "@plan.NavigationPlan.D2";
      for (let offset = 0; offset < planReference.length; offset += 1) {
        await assertDefinition(
          taskDocument,
          "derives_from",
          planReference,
          offset,
          planUri,
          6,
          8,
          10,
        );
      }
      for (let offset = 0; offset < "@R1".length; offset += 1) {
        await assertDefinition(
          specDocument,
          "supersedes [@R1]",
          "@R1",
          offset,
          specUri,
          5,
          4,
          6,
        );
      }
    } finally {
      await Promise.allSettled([
        vscode.workspace.fs.delete(taskUri, { useTrash: false }),
        vscode.workspace.fs.delete(planUri, { useTrash: false }),
        vscode.workspace.fs.delete(specUri, { useTrash: false }),
      ]);
      await vscode.workspace.fs.writeFile(indexUri, originalIndex);
      const restoreIndexEdit = new vscode.WorkspaceEdit();
      restoreIndexEdit.replace(
        indexUri,
        new vscode.Range(
          new vscode.Position(0, 0),
          indexDocument.lineAt(indexDocument.lineCount - 1)
            .rangeIncludingLineBreak.end,
        ),
        originalIndexBuffer,
      );
      await vscode.workspace.applyEdit(restoreIndexEdit);
      await vscode.workspace.fs.delete(specDirectoryUri, {
        recursive: true,
        useTrash: false,
      });
    }
  });

  test("uses VS Code's built-in Markdown grammar for inline code in description prose", async () => {
    const workflowExtension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(workflowExtension);
    const markdownExtension = vscode.extensions.all.find((extension) =>
      extension.packageJSON.contributes?.grammars?.some(
        ({ scopeName }) => scopeName === "text.html.markdown",
      ),
    );
    assert.ok(markdownExtension, "the built-in Markdown grammar is installed");

    const repositoryRoot = path.resolve(workflowExtension.extensionPath, "..");
    const workflowGrammarPath = grammarPathForScope(
      workflowExtension,
      "source.workflow-artifact",
    );
    const markdownGrammarPath = grammarPathForScope(
      markdownExtension,
      "text.html.markdown",
    );
    const workflowGrammar = parseRawGrammar(
      await readFile(workflowGrammarPath, "utf8"),
      workflowGrammarPath,
    );
    const markdownGrammar = parseRawGrammar(
      await readFile(markdownGrammarPath, "utf8"),
      markdownGrammarPath,
    );
    const registry = new Registry({
      onigLib: createOnigLib(repositoryRoot),
      loadGrammar: async (scopeName) => {
        if (scopeName === "source.workflow-artifact") return workflowGrammar;
        if (scopeName === "text.html.markdown") return markdownGrammar;
        return null;
      },
    });

    try {
      const grammar = await registry.loadGrammar("source.workflow-artifact");
      assert.ok(grammar);
      const source = await readFile(
        path.join(repositoryRoot, "test/fixtures/vscode/input/textmate.spec"),
        "utf8",
      );
      const lines = source.split(/\r?\n/);
      const descriptionLine = lines.findIndex((line) =>
        line.includes("Description code `@spec.StableReferences.R1`"),
      );
      assert.notEqual(
        descriptionLine,
        -1,
        "description prose has an inline-code case",
      );

      let state = null;
      let tokens = [];
      for (let index = 0; index <= descriptionLine; index += 1) {
        const tokenized = grammar.tokenizeLine(lines[index], state);
        state = tokenized.ruleStack;
        if (index === descriptionLine) tokens = tokenized.tokens;
      }

      const line = lines[descriptionLine];
      const reference = "@spec.StableReferences.R1";
      const codeSpan = `\`${reference}\``;
      const codeStart = line.indexOf(codeSpan);
      const codeEnd = codeStart + codeSpan.length;
      const codeTokens = tokens.filter(
        ({ startIndex, endIndex }) =>
          endIndex > codeStart && startIndex < codeEnd,
      );
      assert.ok(codeTokens.length, "the inline-code span is tokenized");
      for (const token of codeTokens) {
        assert.ok(token.scopes.includes("markup.inline.raw.string.markdown"));
        assert.ok(
          !token.scopes.includes("variable.other.reference.workflow"),
          "the reference inside inline code is not reference-colored",
        );
      }
      for (const delimiter of [codeStart, codeEnd - 1]) {
        const token = codeTokens.find(
          ({ startIndex, endIndex }) =>
            startIndex <= delimiter && delimiter < endIndex,
        );
        assert.ok(
          token?.scopes.includes("punctuation.definition.raw.markdown"),
        );
      }

      const liveReferenceStart = line.lastIndexOf(reference);
      const liveReferenceToken = tokens.find(
        ({ startIndex, endIndex }) =>
          startIndex <= liveReferenceStart && liveReferenceStart < endIndex,
      );
      assert.ok(
        liveReferenceToken?.scopes.includes(
          "variable.other.reference.workflow",
        ),
        "the same reference outside inline code keeps its reference scope",
      );
    } finally {
      registry.dispose();
    }
  });

  test("applies semantic styling defaults in light, dark, and high-contrast themes", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);

    const workbench = vscode.workspace.getConfiguration("workbench");
    const editor = vscode.workspace.getConfiguration("editor");
    const previousTheme = workbench.get("colorTheme");
    const expectedThemes = [
      { name: "Light+", kind: vscode.ColorThemeKind.Light },
      { name: "Dark+", kind: vscode.ColorThemeKind.Dark },
      {
        name: "Default High Contrast",
        kind: vscode.ColorThemeKind.HighContrast,
      },
      {
        name: "Default High Contrast Light",
        kind: vscode.ColorThemeKind.HighContrastLight,
      },
    ];
    const requiredScopes = [
      "keyword.control.declaration.workflow",
      "entity.name.field.workflow",
      "entity.name.identifier.workflow",
      "entity.name.title.workflow",
      "constant.language.status.workflow",
      "constant.numeric.priority.workflow",
      "variable.other.reference.workflow",
    ];

    try {
      for (const theme of expectedThemes) {
        await workbench.update(
          "colorTheme",
          theme.name,
          vscode.ConfigurationTarget.Global,
        );
        for (let attempt = 0; attempt < 40; attempt += 1) {
          if (
            vscode.workspace.getConfiguration("workbench").get("colorTheme") ===
              theme.name &&
            vscode.window.activeColorTheme.kind === theme.kind
          ) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }

        assert.equal(
          vscode.window.activeColorTheme.kind,
          theme.kind,
          `${theme.name} should be active in the Extension Development Host`,
        );
        const customizations = editor.get("tokenColorCustomizations", {});
        const themeRules = customizations[`[${theme.name}]`]?.textMateRules;
        assert.ok(themeRules, `${theme.name} workflow palette is active`);
        for (const scope of requiredScopes) {
          const rule = themeRules.find(
            (candidate) =>
              candidate.scope === scope ||
              (Array.isArray(candidate.scope) &&
                candidate.scope.includes(scope)),
          );
          assert.ok(rule, `${theme.name} should style ${scope}`);
          if (
            scope.startsWith("entity.name.identifier") ||
            scope.startsWith("entity.name.title") ||
            scope.startsWith("constant.") ||
            scope.startsWith("variable.other.reference")
          ) {
            assert.equal(rule.settings.fontStyle, "bold");
          }
        }
      }
    } finally {
      await workbench.update(
        "colorTheme",
        previousTheme,
        vscode.ConfigurationTarget.Global,
      );
    }

    const semanticScopes =
      extension.packageJSON.contributes.semanticTokenScopes.find(
        ({ language }) => language === "code-spec",
      )?.scopes;
    assert.deepEqual(semanticScopes["type.declaration"], [
      "entity.name.identifier.workflow",
    ]);
    assert.deepEqual(semanticScopes["variable.readonly"], [
      "variable.other.reference.workflow",
    ]);
  });
});
