import {
  RECORDS_DIR,
  configureRecordsDir,
  hasRecordsFolder,
} from "../records-dir.js";
import { statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import {
  dirname,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { spawn, type ChildProcess } from "node:child_process";

import * as vscode from "vscode";

import {
  SpecdClient,
  SpecdConnectionError,
  SpecdProtocolCompatibilityError,
} from "../specd-client.js";
import { SpecdRpcError } from "../specd-protocol.js";
import { CoalescedJob } from "./coalesced-job.js";
import {
  artifactLanguages,
  isEditorPath,
  markdownRecordSelector,
} from "./editor-scope.js";
import type {
  SpecdEditorAnalysis,
  SpecdEditorDocumentInput,
  SpecdEditorHover,
} from "../specd-editor.js";

export interface EditorDocumentContext {
  readonly root: string;
  readonly path: string;
}

export type SpecdAdapterLifecycleTraceEntry =
  | { readonly type: "owned-child-exit"; readonly pid: number | undefined }
  | { readonly type: "owned-child-ready"; readonly pid: number }
  | { readonly type: "owned-child-spawn"; readonly pid: number | undefined }
  | { readonly type: "owned-child-stop"; readonly pid: number | undefined }
  | { readonly type: "stale-daemon-replace"; readonly pid: number }
  | { readonly type: "recovery-start"; readonly pid: number | undefined }
  | { readonly type: "connection-start" };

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
  ownedChildExitListener?: () => void;
}

type DocumentSyncReason =
  | "provider"
  | "connect-replay"
  | "open-event"
  | "change-event";

type DocumentSyncTraceEntry =
  | {
      readonly kind: "attempt";
      readonly path: string;
      readonly reason: DocumentSyncReason;
      readonly eventId?: number;
      readonly version: number;
      readonly changeCount?: number;
    }
  | {
      readonly kind: "rpc";
      readonly path: string;
      readonly reason: DocumentSyncReason;
      readonly method: "editor/open" | "editor/change";
      readonly eventId?: number;
      readonly version: number;
      readonly changeCount?: number;
    };

interface AdapterOptions {
  readonly extensionPath: string;
  readonly output: vscode.OutputChannel;
}

// Diagnostics and semantic tokens for a document wait for typing to settle, so a burst of
// keystrokes costs one editor/analysis round trip instead of two per keystroke.
const analysisDebounceMs = 120;
const artifactSelector = artifactLanguages.map((language) => ({ language }));
// Hover, definition, references and diagnostics also serve Markdown records; the Markdown
// language, its grammar and its formatting stay VS Code's own.
const navigationSelector = [...artifactSelector, markdownRecordSelector];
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

async function contextForDocument(
  document: vscode.TextDocument,
): Promise<EditorDocumentContext | undefined> {
  if (document.uri.scheme !== "file") return undefined;
  const documentPath = resolve(document.uri.fsPath);
  const extension = extname(documentPath).toLowerCase();
  if (![".spec", ".plan", ".task", ".log", ".md"].includes(extension))
    return undefined;

  let directory = dirname(documentPath);
  while (true) {
    if (hasRecordsFolder(directory)) {
      configureRecordsDir(directory);
      const path = relative(directory, documentPath).split(sep).join("/");
      if (isEditorPath(path))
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
      part === RECORDS_DIR &&
      ["plans", "tasks"].includes(parts[index + 1] ?? ""),
  );
  if (workflowIndex > 0) {
    const root = parts.slice(0, workflowIndex).join(sep) || sep;
    const path = parts.slice(workflowIndex).join("/");
    return isEditorPath(path)
      ? { root: await realpath(root).catch(() => root), path }
      : undefined;
  }

  const roots = (vscode.workspace.workspaceFolders ?? [])
    .map(({ uri }) => uri.fsPath)
    .filter((root) => isWithin(root, documentPath))
    .sort((left, right) => right.length - left.length);
  for (const root of roots) {
    const path = relative(root, documentPath).split(sep).join("/");
    if (isEditorPath(path))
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
  private readonly recoveries = new Map<string, Promise<RootSession>>();
  private readonly recoveryAttempts = new Map<string, number>();
  private readonly compatibilityWarnings = new Set<string>();
  private readonly contexts = new Map<
    string,
    Promise<EditorDocumentContext | undefined>
  >();
  private readonly diagnostics =
    vscode.languages.createDiagnosticCollection("workflow-spec");
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly analysisTargets = new Map<
    string,
    {
      readonly session: RootSession;
      readonly context: EditorDocumentContext;
      readonly document: vscode.TextDocument;
    }
  >();
  private readonly analysisJob = new CoalescedJob<
    SpecdEditorAnalysis | undefined
  >({
    delayMs: analysisDebounceMs,
    run: (key) => this.runAnalysis(key),
  });
  private disposed = false;
  private stopping: Promise<void> | undefined;
  private documentEventSequence = 0;
  private documentSyncTrace:
    | ((entry: DocumentSyncTraceEntry) => void)
    | undefined;
  private lifecycleTrace:
    | ((entry: SpecdAdapterLifecycleTraceEntry) => void)
    | undefined;
  private recoveryGapHookForTesting: (() => Promise<void>) | undefined;

  constructor(private readonly options: AdapterOptions) {
    this.subscriptions.push(this.diagnostics);
    this.subscriptions.push(
      vscode.workspace.onDidOpenTextDocument((document) => {
        void this.syncEventDocument(document, true);
      }),
      vscode.workspace.onDidChangeTextDocument(
        ({ document, contentChanges }) => {
          if (contentChanges.length === 0) return;
          const eventId = ++this.documentEventSequence;
          void this.syncEventDocument(
            document,
            false,
            eventId,
            contentChanges.length,
          );
        },
      ),
      vscode.workspace.onDidCloseTextDocument((document) => {
        void this.closeEventDocument(document);
      }),
    );

    this.subscriptions.push(
      vscode.languages.registerHoverProvider(navigationSelector, {
        provideHover: (document, cursor) =>
          this.withDocumentSession(document, async (context, session) => {
            const result = await session.client.editorHover({
              path: context.path,
              version: document.version,
              position: position(cursor),
            });
            return result && result.documentVersion === document.version
              ? hoverFor(result)
              : undefined;
          }),
      }),
      vscode.languages.registerReferenceProvider(navigationSelector, {
        provideReferences: (document, cursor) =>
          this.withDocumentSession(document, async (context, session) => {
            const result = await session.client.editorReferences({
              path: context.path,
              version: document.version,
              position: position(cursor),
            });
            return result && result.documentVersion === document.version
              ? result.links.map(
                  (link) =>
                    new vscode.Location(
                      vscode.Uri.file(
                        resolve(context.root, ...link.filePath.split("/")),
                      ),
                      new vscode.Position(link.line - 1, 0),
                    ),
                )
              : undefined;
          }),
      }),
      vscode.languages.registerDefinitionProvider(navigationSelector, {
        provideDefinition: (document, cursor) =>
          this.withDocumentSession(document, async (context, session) => {
            const result = await session.client.editorDefinition({
              path: context.path,
              version: document.version,
              position: position(cursor),
            });
            return result && result.documentVersion === document.version
              ? [locationLink(context.root, result.target)]
              : undefined;
          }),
      }),
      vscode.languages.registerDocumentSemanticTokensProvider(
        artifactSelector,
        {
          provideDocumentSemanticTokens: async (document) =>
            (await this.withDocumentSession(
              document,
              async (context, session) => {
                const analysis = await this.requestAnalysis(
                  session,
                  context,
                  document,
                );
                if (!analysis || analysis.documentVersion !== document.version)
                  return new vscode.SemanticTokens(new Uint32Array());
                const builder = new vscode.SemanticTokensBuilder(
                  semanticLegend,
                );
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
            )) ?? new vscode.SemanticTokens(new Uint32Array()),
        },
        semanticLegend,
      ),
      vscode.languages.registerDocumentFormattingEditProvider(
        artifactSelector,
        {
          provideDocumentFormattingEdits: (document, formattingOptions) =>
            this.withDocumentSession(document, async (context, session) => {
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
            }).then((edits) => edits ?? []),
        },
      ),
    );

    for (const document of vscode.workspace.textDocuments)
      void this.syncEventDocument(document, true);
  }

  enableDocumentSyncTraceForTesting(
    onTrace: (entry: DocumentSyncTraceEntry) => void,
  ): void {
    this.documentSyncTrace = onTrace;
  }

  enableLifecycleTraceForTesting(
    onTrace: (entry: SpecdAdapterLifecycleTraceEntry) => void,
  ): void {
    this.lifecycleTrace = onTrace;
  }

  pauseAfterRecoveryMapRemovalForTesting(hook: () => Promise<void>): void {
    this.recoveryGapHookForTesting = hook;
  }

  async reconnectForTesting(document: vscode.TextDocument): Promise<void> {
    const result = await this.withDocumentSession(
      document,
      async (_context, session) => {
        await session.client.reconnect();
        await session.client.health();
        return true;
      },
    );
    if (result === undefined)
      throw new Error("Test document has no repository context.");
  }

  async recoverAfterRequestFailureForTesting(
    document: vscode.TextDocument,
  ): Promise<{ readonly initialPid: number; readonly recoveredPid: number }> {
    let initialPid: number | undefined;
    let injectFailure = true;
    const recoveredPid = await this.withDocumentSession(
      document,
      async (_context, session) => {
        const health = await session.client.health();
        if (injectFailure) {
          injectFailure = false;
          initialPid = health.pid;
          throw new SpecdConnectionError(
            "specd request timed out: editor/health (test injection)",
          );
        }
        return health.pid;
      },
    );
    if (initialPid === undefined || recoveredPid === undefined)
      throw new Error("Test document has no repository session.");
    return { initialPid, recoveredPid };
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
    await Promise.allSettled([...this.recoveries.values()]);
    const sessions = await Promise.allSettled(this.sessions.values());
    for (const item of sessions) {
      if (item.status !== "fulfilled") continue;
      const session = item.value;
      this.unwatchOwnedChildFailure(session);
      if (session.ownsChild) {
        const childPid = session.child?.pid;
        const stopped =
          childPid !== undefined && this.ownedChildIsAlive(session.child)
            ? await session.client
                .shutdownIfConnected(childPid)
                .catch(() => false)
            : false;
        if (!stopped) await session.client.close();
        await this.stopOwnedChild(session.child);
      } else {
        await session.client.close();
      }
    }
    this.sessions.clear();
  }

  private async stopOwnedChild(child: ChildProcess | undefined): Promise<void> {
    if (!child || !this.ownedChildIsAlive(child)) return;
    this.traceLifecycle({ type: "owned-child-stop", pid: child.pid });
    await Promise.race([
      new Promise<void>((resolveExit) =>
        child.once("exit", () => resolveExit()),
      ),
      new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 1_000)),
    ]);
    if (this.ownedChildIsAlive(child)) child.kill();
  }

  private ownedChildIsAlive(child: ChildProcess | undefined): boolean {
    if (
      !child ||
      child.pid === undefined ||
      child.exitCode !== null ||
      child.signalCode !== null
    )
      return false;
    try {
      process.kill(child.pid, 0);
      return true;
    } catch (error) {
      return (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "EPERM"
      );
    }
  }

  private traceLifecycle(entry: SpecdAdapterLifecycleTraceEntry): void {
    this.lifecycleTrace?.(entry);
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

  private async syncOpenDocuments(session: RootSession): Promise<void> {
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
            ? this.syncBuffer(
                session,
                openContext,
                openDocument,
                false,
                "connect-replay",
              )
            : Promise.resolve(),
        ),
    );
  }

  private async syncEventDocument(
    document: vscode.TextDocument,
    opening: boolean,
    eventId?: number,
    changeCount?: number,
  ): Promise<void> {
    try {
      const context = await this.context(document);
      if (!context) return;
      await this.withDocumentSession(
        document,
        async (currentContext, session) => {
          await this.publishDiagnostics(session, currentContext, document);
        },
        opening ? "open-event" : "change-event",
        opening,
        eventId,
        changeCount,
      );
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
      this.analysisTargets.delete(document.uri.toString());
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
    reason: DocumentSyncReason,
    eventId?: number,
    changeCount?: number,
  ): Promise<void> {
    const text = document.getText();
    const input: SpecdEditorDocumentInput = {
      path: context.path,
      version: document.version,
      text,
    };
    this.documentSyncTrace?.({
      kind: "attempt",
      path: context.path,
      reason,
      ...(eventId === undefined ? {} : { eventId }),
      version: input.version,
      ...(changeCount === undefined ? {} : { changeCount }),
    });
    await this.enqueueDocument(session, context.path, async () => {
      const current = session.buffers.get(context.path);
      if (current && input.version < current.version) return;
      if (
        current &&
        input.version === current.version &&
        input.text === current.text
      )
        return;
      if (!current || opening) {
        this.documentSyncTrace?.({
          kind: "rpc",
          path: context.path,
          reason,
          method: "editor/open",
          ...(eventId === undefined ? {} : { eventId }),
          version: input.version,
          ...(changeCount === undefined ? {} : { changeCount }),
        });
        await session.client.openEditorDocument(input);
      } else {
        this.documentSyncTrace?.({
          kind: "rpc",
          path: context.path,
          reason,
          method: "editor/change",
          ...(eventId === undefined ? {} : { eventId }),
          version: input.version,
          ...(changeCount === undefined ? {} : { changeCount }),
        });
        await session.client.changeEditorDocument(input);
      }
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
    const result = await this.requestAnalysis(session, context, document);
    if (!result) return;
    const current = vscode.workspace.textDocuments.find(
      ({ uri }) => uri.toString() === document.uri.toString(),
    );
    if (!current || current.version !== result.documentVersion) return;
    this.diagnostics.set(
      document.uri,
      diagnosticsFor(result, document.languageId),
    );
  }

  /**
   * Joins the coalesced analysis run for this document. Resolves undefined when the run was
   * superseded by a newer edit, which publishes its own result.
   */
  private requestAnalysis(
    session: RootSession,
    context: EditorDocumentContext,
    document: vscode.TextDocument,
  ): Promise<SpecdEditorAnalysis | undefined> {
    const key = document.uri.toString();
    this.analysisTargets.set(key, { session, context, document });
    return this.analysisJob.request(key);
  }

  private async runAnalysis(
    key: string,
  ): Promise<SpecdEditorAnalysis | undefined> {
    const target = this.analysisTargets.get(key);
    if (!target || this.disposed) return undefined;
    try {
      return await target.session.client.editorAnalysis({
        path: target.context.path,
        version: target.document.version,
      });
    } catch (error) {
      // The daemon has not received the newest edit yet; the request for that edit runs later.
      if (error instanceof SpecdRpcError && error.code === -32003)
        return undefined;
      throw error;
    }
  }

  private async sessionFor(
    rootDirectory: string,
    previousOwner?: RootSession,
  ): Promise<RootSession> {
    this.assertActive();
    const root = await realpath(rootDirectory).catch(() =>
      resolve(rootDirectory),
    );
    let pending = this.sessions.get(root);
    if (!pending) {
      pending = this.connectOrStart(root, previousOwner).then(
        async (session) => {
          if (this.disposed) {
            await session.client.close();
            if (session.ownsChild) await this.stopOwnedChild(session.child);
            throw new SpecdConnectionError(
              "The VS Code specd adapter stopped during session setup.",
            );
          }
          await this.syncOpenDocuments(session);
          return session;
        },
      );
      this.sessions.set(root, pending);
      pending.catch(() => {
        if (this.sessions.get(root) === pending) this.sessions.delete(root);
      });
    }
    return pending;
  }

  private async withDocumentSession<T>(
    document: vscode.TextDocument,
    operation: (
      context: EditorDocumentContext,
      session: RootSession,
    ) => Promise<T>,
    reason: DocumentSyncReason = "provider",
    opening = false,
    eventId?: number,
    changeCount?: number,
  ): Promise<T | undefined> {
    const context = await this.context(document);
    if (!context) return undefined;
    let session = await this.sessionFor(context.root);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.syncBuffer(
          session,
          context,
          document,
          opening,
          reason,
          eventId,
          changeCount,
        );
        const result = await operation(context, session);
        this.recoveryAttempts.delete(session.root);
        return result;
      } catch (error) {
        if (!(error instanceof SpecdConnectionError) || attempt === 1)
          throw error;
        session = await this.recoverSession(session);
      }
    }
    return undefined;
  }

  private recoverSession(failed: RootSession): Promise<RootSession> {
    if (this.disposed)
      return Promise.reject(
        new SpecdConnectionError("The VS Code specd adapter has stopped."),
      );
    const existing = this.recoveries.get(failed.root);
    if (existing) return existing;
    const recovery = (async () => {
      const currentPromise = this.sessions.get(failed.root);
      const current = await currentPromise?.catch(() => undefined);
      if (this.disposed)
        throw new SpecdConnectionError(
          "The VS Code specd adapter stopped during recovery.",
        );
      if (current && current !== failed) return current;
      if (currentPromise && this.sessions.get(failed.root) === currentPromise)
        this.sessions.delete(failed.root);

      try {
        const recoveryGapHook = this.recoveryGapHookForTesting;
        this.recoveryGapHookForTesting = undefined;
        await recoveryGapHook?.();
        if (this.disposed)
          throw new SpecdConnectionError(
            "The VS Code specd adapter stopped during recovery.",
          );

        const attempts = this.recoveryAttempts.get(failed.root) ?? 0;
        if (attempts >= 1)
          throw new SpecdConnectionError(
            `specd recovery for ${failed.root} already used its one restart attempt.`,
          );
        this.recoveryAttempts.set(failed.root, attempts + 1);
        this.traceLifecycle({
          type: "recovery-start",
          pid: failed.child?.pid,
        });
        const replacement = await this.sessionFor(
          failed.root,
          failed.ownsChild ? failed : undefined,
        );
        if (replacement !== failed) await failed.client.close();
        return replacement;
      } catch (error) {
        await failed.client.close();
        if (failed.ownsChild) await this.stopOwnedChild(failed.child);
        throw error;
      }
    })();
    this.recoveries.set(failed.root, recovery);
    recovery
      .finally(() => {
        if (this.recoveries.get(failed.root) === recovery)
          this.recoveries.delete(failed.root);
      })
      .catch(() => undefined);
    return recovery;
  }

  private onOwnedChildFailure(session: RootSession): void {
    if (this.disposed || this.stopping) return;
    const currentPromise = this.sessions.get(session.root);
    if (!currentPromise) return;
    void currentPromise
      .then((current) => {
        if (
          this.disposed ||
          this.stopping ||
          this.sessions.get(session.root) !== currentPromise ||
          !current.ownsChild ||
          current.child !== session.child
        )
          return;
        return this.recoverSession(current);
      })
      .catch((error: unknown) => this.report("daemon restart", error));
  }

  private watchOwnedChildFailure(session: RootSession): void {
    const child = session.child;
    if (!child) return;
    const listener = () => {
      this.traceLifecycle({ type: "owned-child-exit", pid: child.pid });
      this.onOwnedChildFailure(session);
    };
    session.ownedChildExitListener = listener;
    child.once("exit", listener);
  }

  private unwatchOwnedChildFailure(session: RootSession): void {
    const child = session.child;
    const listener = session.ownedChildExitListener;
    if (!child || !listener) return;
    child.removeListener("exit", listener);
    session.ownedChildExitListener = undefined;
  }

  /**
   * A daemon started by an older install of this extension keeps running after a reinstall or
   * upgrade. It is stale when it reports no build, or was launched from an older copy of this
   * extension's entrypoint.
   */
  private isStaleDaemon(
    build:
      | { readonly entrypoint: string; readonly mtimeMs: number }
      | null
      | undefined,
  ): boolean {
    if (!build) return true;
    const ours = resolve(this.options.extensionPath, "dist", "specd-main.js");
    if (build.entrypoint === ours) {
      try {
        return build.mtimeMs < statSync(ours).mtimeMs;
      } catch {
        return false;
      }
    }
    return build.entrypoint.includes("workflow-spec.workflow-language-support");
  }

  private async waitForEndpointFree(root: string): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      try {
        const probe = await SpecdClient.connect(root, {
          connectTimeoutMs: 100,
          reconnectAttempts: 1,
        });
        await probe.close();
      } catch {
        return;
      }
      await new Promise((done) => setTimeout(done, 100));
    }
  }

  private async connectOrStart(
    root: string,
    previousOwner?: RootSession,
  ): Promise<RootSession> {
    this.assertActive();
    this.traceLifecycle({ type: "connection-start" });
    const previousChild =
      previousOwner?.ownsChild && this.ownedChildIsAlive(previousOwner.child)
        ? previousOwner.child
        : undefined;
    let client: SpecdClient | undefined;
    try {
      client = await SpecdClient.connect(root, {
        connectTimeoutMs: 250,
        reconnectAttempts: 1,
      });
      this.assertActive();
      if (!previousChild) {
        const existing = await client.health();
        if (this.isStaleDaemon(existing.build)) {
          this.traceLifecycle({
            type: "stale-daemon-replace",
            pid: existing.pid,
          });
          await client.shutdownIfConnected(existing.pid);
          await client.close();
          await this.waitForEndpointFree(root);
          throw new SpecdConnectionError(
            "Replaced a specd daemon left over from an older install.",
          );
        }
      }
      if (previousChild) {
        const health = await client.health();
        if (health.pid === previousChild.pid) {
          if (previousOwner) this.unwatchOwnedChildFailure(previousOwner);
          const session: RootSession = {
            root,
            client,
            child: previousChild,
            ownsChild: true,
            buffers: new Map(),
            documentQueues: new Map(),
          };
          this.traceLifecycle({
            type: "owned-child-ready",
            pid: health.pid,
          });
          this.watchOwnedChildFailure(session);
          return session;
        }
        await this.stopOwnedChild(previousChild);
        await previousOwner?.client.close();
      }
      return {
        root,
        client,
        ownsChild: false,
        buffers: new Map(),
        documentQueues: new Map(),
      };
    } catch (error) {
      if (error instanceof SpecdProtocolCompatibilityError) {
        if (previousChild) await this.stopOwnedChild(previousChild);
        await previousOwner?.client.close();
        this.warnIncompatibleDaemon(root);
        throw error;
      }
      if (previousChild) await this.stopOwnedChild(previousChild);
      await previousOwner?.client.close();
      await client?.close();
      this.assertActive();
      const entrypoint = resolve(
        this.options.extensionPath,
        "dist",
        "specd-main.js",
      );
      // V8 grows the young generation to tens of MB during the first full check and never
      // returns those pages, so a small cap keeps the daemon's idle RSS near its live heap.
      const args = [
        "--max-semi-space-size=2",
        entrypoint,
        "--extension-child",
        root,
      ];
      const child = spawn(process.execPath, args, {
        stdio: ["ignore", "ignore", "pipe"],
        env: {
          ...process.env,
          ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
        },
        windowsHide: true,
      });
      this.traceLifecycle({ type: "owned-child-spawn", pid: child.pid });
      let stderr = "";
      let childFailure: Error | undefined;
      let ownedSession: RootSession | undefined;
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = `${stderr}${chunk.toString("utf8")}`.slice(-8_000);
      });
      child.on("error", (error) => {
        childFailure = error;
        this.report("daemon child", error);
        if (ownedSession) this.onOwnedChildFailure(ownedSession);
      });
      const deadline = Date.now() + 10_000;
      let lastError: unknown;
      while (Date.now() < deadline) {
        if (this.disposed) {
          await this.stopOwnedChild(child);
          throw new SpecdConnectionError(
            "The VS Code specd adapter stopped during daemon startup.",
          );
        }
        if (childFailure || (child.exitCode !== null && child.exitCode !== 0))
          break;
        try {
          const client = await SpecdClient.connect(root, {
            connectTimeoutMs: 200,
            reconnectAttempts: 1,
          });
          const health = await client.health();
          if (health.pid === child.pid) {
            const session: RootSession = {
              root,
              client,
              child,
              ownsChild: true,
              buffers: new Map(),
              documentQueues: new Map(),
            };
            ownedSession = session;
            this.traceLifecycle({
              type: "owned-child-ready",
              pid: health.pid,
            });
            this.watchOwnedChildFailure(session);
            return session;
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

  private warnIncompatibleDaemon(root: string): void {
    if (this.compatibilityWarnings.has(root)) return;
    this.compatibilityWarnings.add(root);
    const message =
      `The running specd daemon for ${root} lacks current editor methods. ` +
      "Close or upgrade that daemon; Workflow and Spec will retry on the next editor request.";
    this.options.output.appendLine(message);
    void vscode.window.showWarningMessage(message).then(
      () => undefined,
      () => undefined,
    );
  }

  private assertActive(): void {
    if (this.disposed)
      throw new SpecdConnectionError("The VS Code specd adapter has stopped.");
  }

  private report(operation: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.options.output.appendLine(`${operation}: ${message}`);
  }
}
