import * as vscode from "vscode";

import { SpecdEditorAdapter } from "./specd-adapter.js";

let adapter: SpecdEditorAdapter | undefined;
type DocumentSyncTraceEntry = {
  kind: "attempt" | "rpc";
  path: string;
  reason: string;
  method?: "editor/open" | "editor/change";
  eventId?: number;
  version: number;
  changeCount?: number;
};

export async function activate(context: vscode.ExtensionContext): Promise<
  | {
      readonly reconnectSpecdForTesting: (
        document: vscode.TextDocument,
      ) => Promise<void>;
      readonly enableDocumentSyncTraceForTesting: () => void;
      readonly resetDocumentSyncTraceForTesting: () => void;
      readonly takeDocumentSyncTraceForTesting: () => readonly DocumentSyncTraceEntry[];
    }
  | undefined
> {
  const output = vscode.window.createOutputChannel("Workflow and Spec");
  let documentSyncTrace: DocumentSyncTraceEntry[] | undefined;
  const testing = context.extensionMode === vscode.ExtensionMode.Test;
  adapter = new SpecdEditorAdapter({
    extensionPath: context.extensionPath,
    output,
  });
  context.subscriptions.push(output, adapter);

  if (testing) {
    return {
      reconnectSpecdForTesting: (document) =>
        adapter!.reconnectForTesting(document),
      enableDocumentSyncTraceForTesting: () => {
        documentSyncTrace ??= [];
        adapter!.enableDocumentSyncTraceForTesting((entry) =>
          documentSyncTrace?.push(entry),
        );
      },
      resetDocumentSyncTraceForTesting: () =>
        documentSyncTrace?.splice(0) ?? [],
      takeDocumentSyncTraceForTesting: () => documentSyncTrace?.splice(0) ?? [],
    };
  }
}

export async function deactivate(): Promise<void> {
  await adapter?.stop();
  adapter = undefined;
}
