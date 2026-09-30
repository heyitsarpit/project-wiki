import * as vscode from "vscode";

import {
  SpecdEditorAdapter,
  type SpecdAdapterLifecycleTraceEntry,
} from "./specd-adapter.js";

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
      readonly recoverAfterRequestFailureForTesting: (
        document: vscode.TextDocument,
      ) => Promise<{
        readonly initialPid: number;
        readonly recoveredPid: number;
      }>;
      readonly stopSpecdForTesting: () => Promise<void>;
      readonly enableDocumentSyncTraceForTesting: () => void;
      readonly resetDocumentSyncTraceForTesting: () => void;
      readonly takeDocumentSyncTraceForTesting: () => readonly DocumentSyncTraceEntry[];
      readonly enableSpecdLifecycleTraceForTesting: () => void;
      readonly readSpecdLifecycleTraceForTesting: () => readonly SpecdAdapterLifecycleTraceEntry[];
      readonly resetSpecdLifecycleTraceForTesting: () => void;
      readonly pauseAfterRecoveryMapRemovalForTesting: (
        hook: () => Promise<void>,
      ) => void;
    }
  | undefined
> {
  const output = vscode.window.createOutputChannel("Workflow and Spec");
  let documentSyncTrace: DocumentSyncTraceEntry[] | undefined;
  let specdLifecycleTrace: SpecdAdapterLifecycleTraceEntry[] | undefined;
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
      recoverAfterRequestFailureForTesting: (document) =>
        adapter!.recoverAfterRequestFailureForTesting(document),
      stopSpecdForTesting: () => adapter!.stop(),
      enableDocumentSyncTraceForTesting: () => {
        documentSyncTrace ??= [];
        adapter!.enableDocumentSyncTraceForTesting((entry) =>
          documentSyncTrace?.push(entry),
        );
      },
      resetDocumentSyncTraceForTesting: () =>
        documentSyncTrace?.splice(0) ?? [],
      takeDocumentSyncTraceForTesting: () => documentSyncTrace?.splice(0) ?? [],
      enableSpecdLifecycleTraceForTesting: () => {
        specdLifecycleTrace = [];
        adapter!.enableLifecycleTraceForTesting((entry) =>
          specdLifecycleTrace?.push(entry),
        );
      },
      readSpecdLifecycleTraceForTesting: () => [...(specdLifecycleTrace ?? [])],
      resetSpecdLifecycleTraceForTesting: () => specdLifecycleTrace?.splice(0),
      pauseAfterRecoveryMapRemovalForTesting: (hook) =>
        adapter!.pauseAfterRecoveryMapRemovalForTesting(hook),
    };
  }
}

export async function deactivate(): Promise<void> {
  await adapter?.stop();
  adapter = undefined;
}
