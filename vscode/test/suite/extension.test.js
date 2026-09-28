import assert from "node:assert/strict";
import path from "node:path";

import * as vscode from "vscode";

suite("Workflow language support", () => {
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
    const targetUri =
      "targetUri" in definition ? definition.targetUri : definition.uri;
    const targetRange =
      "targetSelectionRange" in definition
        ? definition.targetSelectionRange
        : definition.range;
    assert.equal(
      vscode.Uri.parse(targetUri).fsPath,
      path.join(workspace.uri.fsPath, "specs/a/Shared.spec"),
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
});
