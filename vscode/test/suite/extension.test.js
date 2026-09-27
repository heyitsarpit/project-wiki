import assert from "node:assert/strict";
import path from "node:path";

import * as vscode from "vscode";

suite("Workflow language support", () => {
  test("activates and navigates an indexed @spec reference to its declaration", async () => {
    const extension = vscode.extensions.getExtension("workflow-spec.workflow-language-support");
    assert.ok(extension, "extension is installed in the Extension Development Host");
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
    const referenceCharacter = referenceLine.text.indexOf("@spec.AlphaSpec.R1") + 10;
    const definitions = await vscode.commands.executeCommand(
      "vscode.executeDefinitionProvider",
      document.uri,
      new vscode.Position(referenceLine.lineNumber, referenceCharacter),
    );

    assert.ok(Array.isArray(definitions) && definitions.length === 1);
    const definition = definitions[0];
    const targetUri = "targetUri" in definition ? definition.targetUri : definition.uri;
    const targetRange =
      "targetSelectionRange" in definition ? definition.targetSelectionRange : definition.range;
    assert.equal(
      vscode.Uri.parse(targetUri).fsPath,
      path.join(workspace.uri.fsPath, "specs/a/Shared.spec"),
    );
    assert.equal(targetRange.start.line, 17);
    assert.equal(targetRange.start.character, 4);
    assert.equal(targetRange.end.character, 6);
  });
});
