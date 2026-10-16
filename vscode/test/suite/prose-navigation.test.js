import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as vscode from "vscode";

suite("Workflow prose navigation through the running extension", () => {
  test("starts a watched daemon and resolves prose definition and hover", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "workflow-prose-host-"));
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    const api = await extension.activate();
    try {
      for (let i = 0; i < 80; i++) {
        await mkdir(path.join(root, `source/package-${i}/src`), {
          recursive: true,
        });
      }
      await mkdir(path.join(root, "workflow/plans"), { recursive: true });
      await writeFile(path.join(root, "workflow/spec.index"), "");
      const originPath = path.join(root, "workflow/plans/Hosts.plan");
      const targetPath = path.join(root, "workflow/plans/Artifacts.plan");
      await writeFile(
        originPath,
        "plan Hosts\ntitle Hosts\ngoal\n    Persistence belongs to @plan.Artifacts.O1.\n",
      );
      await writeFile(
        targetPath,
        "plan Artifacts\ntitle Artifacts\ngoal\n    Keep data.\noutcomes\n    O1 Preserve durable artifacts.\n",
      );
      const document = await vscode.workspace.openTextDocument(originPath);
      await vscode.window.showTextDocument(document);
      assert.equal(document.languageId, "code-plan");
      const cursor = new vscode.Position(
        3,
        document.lineAt(3).text.indexOf("@plan.Artifacts.O1") + 4,
      );
      const definitions = await vscode.commands.executeCommand(
        "vscode.executeDefinitionProvider",
        document.uri,
        cursor,
      );
      assert.ok(
        definitions?.length,
        "registered provider returns the prose target",
      );
      const target = definitions[0].targetUri ?? definitions[0].uri;
      assert.equal(await realpath(target.fsPath), await realpath(targetPath));
      const hovers = await vscode.commands.executeCommand(
        "vscode.executeHoverProvider",
        document.uri,
        cursor,
      );
      assert.ok(
        hovers?.some((hover) =>
          hover.contents.some((content) =>
            (typeof content === "string" ? content : content.value).includes(
              "Preserve durable artifacts",
            ),
          ),
        ),
        "registered provider returns target content",
      );
    } finally {
      await api?.stopSpecdForTesting();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await rm(root, { recursive: true, force: true });
    }
  });
});
