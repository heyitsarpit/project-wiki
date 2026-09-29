import * as vscode from "vscode";

import { SpecdEditorAdapter } from "./specd-adapter.js";

let adapter: SpecdEditorAdapter | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<
  | {
      readonly reconnectSpecdForTesting: (
        document: vscode.TextDocument,
      ) => Promise<void>;
      readonly resetDocumentSyncTraceForTesting: () => void;
      readonly takeDocumentSyncTraceForTesting: () => readonly {
        kind: "attempt" | "rpc";
        path: string;
        reason: string;
        method?: "editor/open" | "editor/change";
        eventId?: number;
        version: number;
        changeCount?: number;
      }[];
    }
  | undefined
> {
  const output = vscode.window.createOutputChannel("Workflow and Spec");
  const documentSyncTrace: {
    kind: "attempt" | "rpc";
    path: string;
    reason: string;
    method?: "editor/open" | "editor/change";
    eventId?: number;
    version: number;
    changeCount?: number;
  }[] = [];
  const testing = context.extensionMode === vscode.ExtensionMode.Test;
  adapter = new SpecdEditorAdapter({
    extensionPath: context.extensionPath,
    output,
    onDocumentSyncTrace: testing
      ? (entry) => documentSyncTrace.push(entry)
      : undefined,
  });
  context.subscriptions.push(output, adapter);

  if (testing) {
    return {
      reconnectSpecdForTesting: (document) =>
        adapter!.reconnectForTesting(document),
      resetDocumentSyncTraceForTesting: () => documentSyncTrace.splice(0),
      takeDocumentSyncTraceForTesting: () => documentSyncTrace.splice(0),
    };
  }
}

export async function deactivate(): Promise<void> {
  await adapter?.stop();
  adapter = undefined;
}
