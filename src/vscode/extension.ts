import * as vscode from "vscode";

import { SpecdEditorAdapter } from "./specd-adapter.js";

let adapter: SpecdEditorAdapter | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<
  | {
      readonly reconnectSpecdForTesting: (
        document: vscode.TextDocument,
      ) => Promise<void>;
    }
  | undefined
> {
  const output = vscode.window.createOutputChannel("Workflow and Spec");
  adapter = new SpecdEditorAdapter({
    extensionPath: context.extensionPath,
    output,
  });
  context.subscriptions.push(output, adapter);

  if (context.extensionMode === vscode.ExtensionMode.Test) {
    return {
      reconnectSpecdForTesting: (document) =>
        adapter!.reconnectForTesting(document),
    };
  }
}

export async function deactivate(): Promise<void> {
  await adapter?.stop();
  adapter = undefined;
}
