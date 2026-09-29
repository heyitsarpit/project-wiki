import { lstat, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { spawn, type ChildProcess } from "node:child_process";

import * as vscode from "vscode";

import { SpecdClient, SpecdConnectionError } from "../specd-client.js";
import type {
  SpecdEditorAnalysis,
  SpecdEditorDocumentInput,
  SpecdEditorHover,
} from "../specd-editor.js";

export interface EditorDocumentContext {
  readonly root: string;
  readonly path: string;
}

interface OpenBuffer {
  readonly version: number;
  readonly text: string;
}

interface RootSession {
  readonly root: string;
  readonly client: SpecdClient;
  readonly child?: ChildProcess;
  readonly ownsChild: boolean;
  readonly buffers: Map<string, OpenBuffer>;
  readonly documentQueues: Map<string, Promise<void>>;
}

interface AdapterOptions {
  readonly extensionPath: string;
  readonly output: vscode.OutputChannel;
}

const artifactLanguages = ["code-spec", "code-plan", "code-task"] as const;
const artifactSelector = artifactLanguages.map((language) => ({ language }));
const semanticLegend = new vscode.SemanticTokensLegend(
  ["type", "workflowReference"],
  ["declaration", "readonly"],
);

function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return (
    path === "" ||
    (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
  );
}

function isArtifactPath(path: string): boolean {
  if (
    !path ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    return false;
  if (path === "spec.index" || path.endsWith(".spec")) return true;
  if (path.startsWith("workflow/plans/") && path.endsWith(".plan")) return true;
  return path.startsWith("workflow/tasks/") && path.endsWith(".task");
}

async function hasRegularIndex(directory: string): Promise<boolean> {
  try {
    const stat = await lstat(resolve(directory, "spec.index"));
    return stat.isFile() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

async function contextForDocument(
  document: vscode.TextDocument,
): Promise<EditorDocumentContext | undefined> {
  if (document.uri.scheme !== "file") return undefined;
  const documentPath = resolve(document.uri.fsPath);
  const extension = extname(documentPath).toLowerCase();
  const isIndex = basename(documentPath) === "spec.index";
  if (!isIndex && ![".spec", ".plan", ".task"].includes(extension))
    return undefined;

  let directory = isIndex ? dirname(documentPath) : dirname(documentPath);
  if (isIndex) {
    return {
      root: await realpath(directory).catch(() => directory),
      path: "spec.index",
    };
  }

  while (true) {
    if (await hasRegularIndex(directory)) {
      const path = relative(directory, documentPath).split(sep).join("/");
      if (isArtifactPath(path))
        return {
          root: await realpath(directory).catch(() => directory),
          path,
        };
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }

  const parts = documentPath.split(sep);
  const workflowIndex = parts.findIndex(
    (part, index) =>
      part === "workflow" &&
      ["plans", "tasks"].includes(parts[index + 1] ?? ""),
  );
  if (workflowIndex > 0) {
    const root = parts.slice(0, workflowIndex).join(sep) || sep;
    const path = parts.slice(workflowIndex).join("/");
    return isArtifactPath(path)
      ? { root: await realpath(root).catch(() => root), path }
      : undefined;
  }

  const roots = (vscode.workspace.workspaceFolders ?? [])
    .map(({ uri }) => uri.fsPath)
    .filter((root) => isWithin(root, documentPath))
    .sort((left, right) => right.length - left.length);
  for (const root of roots) {
    const path = relative(root, documentPath).split(sep).join("/");
    if (isArtifactPath(path))
      return { root: await realpath(root).catch(() => root), path };
  }
  return undefined;
}

function position(value: vscode.Position) {
  return { line: value.line, character: value.character };
}

function range(value: {
  readonly start: { readonly line: number; readonly character: number };
  readonly end: { readonly line: number; readonly character: number };
}): vscode.Range {
  return new vscode.Range(
    value.start.line,
    value.start.character,
    value.end.line,
    value.end.character,
  );
}

function locationLink(
  root: string,
  target: {
    readonly path: string;
    readonly line: number;
    readonly startCharacter: number;
    readonly endCharacter: number;
    readonly originLine: number;
    readonly originStartCharacter: number;
    readonly originEndCharacter: number;
  },
): vscode.LocationLink {
  const targetUri = vscode.Uri.file(resolve(root, ...target.path.split("/")));
  const targetLine = target.line - 1;
  return {
    targetUri,
    targetRange: new vscode.Range(
      targetLine,
      0,
      targetLine,
      target.endCharacter,
    ),
    targetSelectionRange: new vscode.Range(
      targetLine,
      target.startCharacter,
      targetLine,
      target.endCharacter,
    ),
    originSelectionRange: new vscode.Range(
      target.originLine - 1,
      target.originStartCharacter,
      target.originLine - 1,
      target.originEndCharacter,
    ),
  };
}

function diagnosticsFor(
  analysis: SpecdEditorAnalysis,
  languageId: string,
): vscode.Diagnostic[] {
  return analysis.diagnostics.map((item) => {
    const diagnostic = new vscode.Diagnostic(
      range(item.range),
      item.message,
      vscode.DiagnosticSeverity.Error,
    );
    diagnostic.code = item.code;
    diagnostic.source = languageId;
    return diagnostic;
  });
}

function hoverFor(result: SpecdEditorHover): vscode.Hover {
  const contents = result.markdown
    ? new vscode.MarkdownString(result.contents)
    : result.contents;
  return new vscode.Hover(contents, range(result.range));
}

export class SpecdEditorAdapter implements vscode.Disposable {
  private readonly sessions = new Map<string, Promise<RootSession>>();
  private readonly contexts = new Map<
    string,
    Promise<EditorDocumentContext | undefined>
  >();
  private readonly diagnostics =
    vscode.languages.createDiagnosticCollection("workflow-spec");
  private readonly subscriptions: vscode.Disposable[] = [];
  private disposed = false;
  private stopping: Promise<void> | undefined;

  constructor(private readonly options: AdapterOptions) {
    this.subscriptions.push(this.diagnostics);
    this.subscriptions.push(
      vscode.workspace.onDidOpenTextDocument((document) => {
        void this.syncEventDocument(document, true);
      }),
      vscode.workspace.onDidChangeTextDocument(({ document }) => {
        void this.syncEventDocument(document, false);
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        void this.closeEventDocument(document);
      }),
    );

    this.subscriptions.push(
      vscode.languages.registerHoverProvider(artifactSelector, {
        provideHover: async (document, cursor) => {
          const context = await this.prepareDocument(document);
          if (!context) return undefined;
          const session = await this.sessionFor(context.root);
          const result = await session.client.editorHover({
            path: context.path,
            version: document.version,
            position: position(cursor),
          });
          return result && result.documentVersion === document.version
            ? hoverFor(result)
            : undefined;
        },
      }),
      vscode.languages.registerDefinitionProvider(artifactSelector, {
        provideDefinition: async (document, cursor) => {
          const context = await this.prepareDocument(document);
          if (!context) return undefined;
          const session = await this.sessionFor(context.root);
          const result = await session.client.editorDefinition({
            path: context.path,
            version: document.version,
            position: position(cursor),
          });
          return result && result.documentVersion === document.version
            ? [locationLink(context.root, result.target)]
            : undefined;
        },
      }),
      vscode.languages.registerDocumentSemanticTokensProvider(
        artifactSelector,
        {
          provideDocumentSemanticTokens: async (document) => {
            const context = await this.prepareDocument(document);
            if (!context) return new vscode.SemanticTokens(new Uint32Array());
            const session = await this.sessionFor(context.root);
            const analysis = await session.client.editorAnalysis({
              path: context.path,
              version: document.version,
            });
            if (analysis.documentVersion !== document.version)
              return new vscode.SemanticTokens(new Uint32Array());
            const builder = new vscode.SemanticTokensBuilder(semanticLegend);
            for (const token of analysis.semanticTokens) {
              builder.push(
                new vscode.Range(
                  token.line,
                  token.character,
                  token.line,
                  token.character + token.length,
                ),
                token.type,
                [token.modifier],
              );
            }
            return builder.build();
          },
        },
        semanticLegend,
      ),
      vscode.languages.registerDocumentFormattingEditProvider(
        artifactSelector,
        {
          provideDocumentFormattingEdits: async (
            document,
            formattingOptions,
          ) => {
            const context = await this.prepareDocument(document);
            if (!context) return [];
            const session = await this.sessionFor(context.root);
            const result = await session.client.editorFormat({
              path: context.path,
              version: document.version,
              tabSize: formattingOptions.tabSize,
            });
            if (result.documentVersion !== document.version) return [];
            if (result.text === document.getText()) return [];
            return [
              vscode.TextEdit.replace(
                new vscode.Range(
                  document.positionAt(0),
                  document.positionAt(document.getText().length),
                ),
                result.text,
              ),
            ];
          },
        },
      ),
    );

    for (const document of vscode.workspace.textDocuments)
      void this.syncEventDocument(document, true);
  }

  async reconnectForTesting(document: vscode.TextDocument): Promise<void> {
    const context = await this.prepareDocument(document);
    if (!context) throw new Error("Test document has no repository context.");
    const session = await this.sessionFor(context.root);
    await session.client.reconnect();
    await session.client.health();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const subscription of this.subscriptions) subscription.dispose();
    this.stopping = this.disposeSessions();
  }

  async stop(): Promise<void> {
    this.dispose();
    await this.stopping;
  }

  private async disposeSessions(): Promise<void> {
    const sessions = await Promise.allSettled(this.sessions.values());
    for (const item of sessions) {
      if (item.status !== "fulfilled") continue;
      const session = item.value;
      if (session.ownsChild) {
        try {
          await session.client.shutdown();
        } catch {
          await session.client.close();
        }
        await this.stopOwnedChild(session.child);
      } else {
        await session.client.close();
      }
    }
    this.sessions.clear();
  }

  private async stopOwnedChild(child: ChildProcess | undefined): Promise<void> {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await Promise.race([
      new Promise<void>((resolveExit) =>
        child.once("exit", () => resolveExit()),
      ),
      new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 1_000)),
    ]);
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }

  private context(document: vscode.TextDocument) {
    const key = document.uri.toString();
    let pending = this.contexts.get(key);
    if (!pending) {
      pending = contextForDocument(document);
      this.contexts.set(key, pending);
    }
    return pending;
  }

  private async prepareDocument(
    document: vscode.TextDocument,
  ): Promise<EditorDocumentContext | undefined> {
    const context = await this.context(document);
    if (!context) return undefined;
    const session = await this.sessionFor(context.root);
    const contexts = await Promise.all(
      vscode.workspace.textDocuments.map(async (openDocument) => ({
        document: openDocument,
        context: await this.context(openDocument),
      })),
    );
    await Promise.all(
      contexts
        .filter(
          ({ context: openContext }) => openContext?.root === session.root,
        )
        .map(({ document: openDocument, context: openContext }) =>
          openContext
            ? this.syncBuffer(session, openContext, openDocument, false)
            : Promise.resolve(),
        ),
    );
    await this.syncBuffer(session, context, document, false);
    return context;
  }

  private async syncEventDocument(
    document: vscode.TextDocument,
    opening: boolean,
  ): Promise<void> {
    try {
      const context = await this.context(document);
      if (!context) return;
      const session = await this.sessionFor(context.root);
      await this.syncBuffer(session, context, document, opening);
      if (context.path !== "spec.index") {
        await this.publishDiagnostics(session, context, document);
      }
    } catch (error) {
      this.report("document sync", error);
    }
  }

  private async closeEventDocument(
    document: vscode.TextDocument,
  ): Promise<void> {
    const context = await this.context(document);
    if (!context) return;
    const sessionPromise = this.sessions.get(context.root);
    if (!sessionPromise) {
      this.contexts.delete(document.uri.toString());
      return;
    }
    try {
      const session = await sessionPromise;
      await this.enqueueDocument(session, context.path, async () => {
        const current = session.buffers.get(context.path);
        if (!current) return;
        session.buffers.delete(context.path);
        await session.client.closeEditorDocument({
          path: context.path,
          version: Math.max(document.version, current.version),
        });
      });
      this.diagnostics.delete(document.uri);
    } catch (error) {
      this.report("document close", error);
    } finally {
      this.contexts.delete(document.uri.toString());
    }
  }

  private async syncBuffer(
    session: RootSession,
    context: EditorDocumentContext,
    document: vscode.TextDocument,
    opening: boolean,
  ): Promise<void> {
    const text = document.getText();
    const input: SpecdEditorDocumentInput = {
      path: context.path,
      version: document.version,
      text,
    };
    await this.enqueueDocument(session, context.path, async () => {
      const current = session.buffers.get(context.path);
      if (current && input.version < current.version) return;
      if (
        current &&
        input.version === current.version &&
        input.text === current.text
      )
        return;
      if (!current || opening) await session.client.openEditorDocument(input);
      else await session.client.changeEditorDocument(input);
      session.buffers.set(context.path, { version: input.version, text });
    });
  }

  private enqueueDocument(
    session: RootSession,
    path: string,
    operation: () => Promise<void>,
  ): Promise<void> {
    const previous = session.documentQueues.get(path) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    session.documentQueues.set(path, next);
    return next.finally(() => {
      if (session.documentQueues.get(path) === next)
        session.documentQueues.delete(path);
    });
  }

  private async publishDiagnostics(
    session: RootSession,
    context: EditorDocumentContext,
    document: vscode.TextDocument,
  ): Promise<void> {
    const result = await session.client.editorAnalysis({
      path: context.path,
      version: document.version,
    });
    const current = vscode.workspace.textDocuments.find(
      ({ uri }) => uri.toString() === document.uri.toString(),
    );
    if (!current || current.version !== result.documentVersion) return;
    this.diagnostics.set(
      document.uri,
      diagnosticsFor(result, document.languageId),
    );
  }

  private async sessionFor(rootDirectory: string): Promise<RootSession> {
    const root = await realpath(rootDirectory).catch(() =>
      resolve(rootDirectory),
    );
    let pending = this.sessions.get(root);
    if (!pending) {
      pending = this.connectOrStart(root);
      this.sessions.set(root, pending);
      pending.catch(() => {
        if (this.sessions.get(root) === pending) this.sessions.delete(root);
      });
    }
    return pending;
  }

  private async connectOrStart(root: string): Promise<RootSession> {
    try {
      const client = await SpecdClient.connect(root, {
        connectTimeoutMs: 250,
        reconnectAttempts: 1,
      });
      return {
        root,
        client,
        ownsChild: false,
        buffers: new Map(),
        documentQueues: new Map(),
      };
    } catch {
      const entrypoint = resolve(
        this.options.extensionPath,
        "dist",
        "specd-main.js",
      );
      const args = [entrypoint, "--extension-child", root];
      const child = spawn(process.execPath, args, {
        stdio: ["ignore", "ignore", "pipe"],
        env: {
          ...process.env,
          ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
        },
        windowsHide: true,
      });
      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = `${stderr}${chunk.toString("utf8")}`.slice(-8_000);
      });
      child.on("error", (error) => this.report("daemon child", error));
      const deadline = Date.now() + 10_000;
      let lastError: unknown;
      while (Date.now() < deadline) {
        if (child.exitCode !== null && child.exitCode !== 0) break;
        try {
          const client = await SpecdClient.connect(root, {
            connectTimeoutMs: 200,
            reconnectAttempts: 1,
          });
          const health = await client.health();
          if (health.pid === child.pid) {
            return {
              root,
              client,
              child,
              ownsChild: true,
              buffers: new Map(),
              documentQueues: new Map(),
            };
          }
          child.kill();
          return {
            root,
            client,
            ownsChild: false,
            buffers: new Map(),
            documentQueues: new Map(),
          };
        } catch (error) {
          lastError = error;
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 40));
      }
      if (child.exitCode === null && child.signalCode === null) child.kill();
      throw new SpecdConnectionError(
        `Could not start the workflow daemon for ${root}${stderr ? `: ${stderr.trim()}` : ""}`,
        { cause: lastError },
      );
    }
  }

  private report(operation: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.options.output.appendLine(`${operation}: ${message}`);
  }
}
