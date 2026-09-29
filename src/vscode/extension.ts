import * as path from "node:path";

import * as vscode from "vscode";
import {
  LanguageClient,
  State,
  TransportKind,
} from "vscode-languageclient/node";

import { workflowSpecIndexDocumentNotification } from "./spec-index-notification.js";

let client: LanguageClient | undefined;

export async function activate(
  context: vscode.ExtensionContext,
): Promise<
  { readonly restartLanguageServerForTesting: () => Promise<void> } | undefined
> {
  const serverModule = context.asAbsolutePath(path.join("dist", "server.js"));
  const serverOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: { execArgv: ["--nolazy", "--inspect=6009"] },
    },
  };
  const clientOptions: import("vscode-languageclient/node").LanguageClientOptions =
    {
      documentSelector: ["code-spec", "code-plan", "code-task"],
      synchronize: { configurationSection: "workflow" },
    };
  client = new LanguageClient(
    "workflowLanguageServer",
    "Workflow files",
    serverOptions,
    clientOptions,
  );
  context.subscriptions.push(client);

  const syncSpecIndexDocument = (
    document: vscode.TextDocument,
    text: string | null = document.getText(),
  ): void => {
    if (
      document.uri.scheme !== "file" ||
      path.basename(document.uri.fsPath) !== "spec.index"
    ) {
      return;
    }
    void client?.sendNotification(workflowSpecIndexDocumentNotification, {
      uri: document.uri.toString(),
      text,
    });
  };
  context.subscriptions.push(
    client.onDidChangeState(({ newState }) => {
      if (newState === State.Running) {
        for (const document of vscode.workspace.textDocuments) {
          syncSpecIndexDocument(document);
        }
      }
    }),
  );
  await client.start();
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((document) =>
      syncSpecIndexDocument(document),
    ),
    vscode.workspace.onDidChangeTextDocument(({ document }) =>
      syncSpecIndexDocument(document),
    ),
    vscode.workspace.onDidSaveTextDocument((document) =>
      syncSpecIndexDocument(document),
    ),
    vscode.workspace.onDidCloseTextDocument((document) =>
      syncSpecIndexDocument(document, null),
    ),
  );
  for (const document of vscode.workspace.textDocuments)
    syncSpecIndexDocument(document);

  if (context.extensionMode === vscode.ExtensionMode.Test) {
    return {
      restartLanguageServerForTesting: async () => {
        await client?.restart();
      },
    };
  }
}

export async function deactivate(): Promise<void> {
  await client?.stop();
  client = undefined;
}
