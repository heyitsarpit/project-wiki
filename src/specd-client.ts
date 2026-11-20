import { createConnection, type Socket } from "node:net";

import type { RepositoryCheckResult } from "./checked-repository.js";
import type {
  WorkflowWorkspaceGraph,
  WorkflowWorkspaceReference,
} from "./workflow-workspace.js";
import type { WorkflowDefinitionTarget } from "./vscode/definition.js";
import type { TaskProgress } from "./repository-graph.js";
import type {
  SpecdEditorAnalysis,
  SpecdEditorDefinition,
  SpecdEditorDefinitionInput,
  SpecdEditorReferences,
  SpecdEditorReferencesInput,
  SpecdEditorDocumentInput,
  SpecdEditorFormatInput,
  SpecdEditorFormatResult,
  SpecdEditorHover,
  SpecdEditorHoverInput,
} from "./specd-editor.js";
import {
  JsonLineFrameDecoder,
  SpecdRpcError,
  SPEC_D_MAX_FRAME_BYTES,
  SPEC_D_PROTOCOL_VERSION,
  isRecord,
} from "./specd-protocol.js";
import { resolveSpecdEndpoint } from "./specd-endpoint.js";
import type {
  WorkflowQueryRequest,
  WorkflowQueryResult,
} from "./workflow-application.js";

export interface SpecdClientOptions {
  readonly requestTimeoutMs?: number;
  readonly connectTimeoutMs?: number;
  readonly reconnectAttempts?: number;
  readonly reconnectDelayMs?: number;
}

export type SpecdStatus =
  | {
      readonly kind: "task";
      readonly target: string;
      readonly status: string;
      readonly ready: boolean;
      readonly reasons: readonly string[];
      readonly unresolvedBlockers: readonly string[];
      readonly epicId: string;
      readonly phaseId: string;
      readonly filePath: string;
    }
  | {
      readonly kind: "epic";
      readonly target: string;
      readonly status: string;
      readonly progress: TaskProgress | undefined;
    };

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface ClientConnection {
  readonly socket: Socket;
  readonly decoder: JsonLineFrameDecoder;
  readonly pending: Map<number | string | null, PendingRequest>;
  closed: boolean;
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

export class SpecdConnectionError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SpecdConnectionError";
  }
}

export class SpecdProtocolCompatibilityError extends SpecdConnectionError {
  constructor(message: string) {
    super(message);
    this.name = "SpecdProtocolCompatibilityError";
  }
}

/** Small version-negotiating JSON-RPC client with bounded reconnects. */
export class SpecdClient {
  private connection: ClientConnection | undefined;
  private connecting: Promise<ClientConnection> | undefined;
  private nextId = 1;
  private isClosed = false;
  private currentWorkspaceVersion: number | undefined;
  private supportedMethods: ReadonlySet<string> = new Set();
  private readonly editorDocuments = new Map<
    string,
    SpecdEditorDocumentInput
  >();

  private constructor(
    readonly root: string,
    readonly endpoint: string,
    private readonly options: SpecdClientOptions,
  ) {}

  static async connect(
    rootDirectory: string,
    options: SpecdClientOptions = {},
  ): Promise<SpecdClient> {
    const endpoint = await resolveSpecdEndpoint(rootDirectory);
    const client = new SpecdClient(endpoint.root, endpoint.address, options);
    await client.ensureConnected();
    return client;
  }

  get workspaceVersion(): number | undefined {
    return this.currentWorkspaceVersion;
  }

  async check(): Promise<RepositoryCheckResult> {
    return (await this.request("check")) as RepositoryCheckResult;
  }

  async query(request: WorkflowQueryRequest): Promise<WorkflowQueryResult> {
    const connection = await this.ensureConnected();
    if (!this.supportedMethods.has("query/execute"))
      throw new SpecdProtocolCompatibilityError(
        "specd does not support workflow query projection.",
      );
    return (await this.sendRequest(
      connection,
      "query/execute",
      request,
    )) as WorkflowQueryResult;
  }

  async references(
    filter: {
      readonly sourcePath?: string;
      readonly target?: string;
    } = {},
  ): Promise<readonly WorkflowWorkspaceReference[]> {
    return (await this.request(
      "references",
      filter,
    )) as readonly WorkflowWorkspaceReference[];
  }

  async graph(): Promise<WorkflowWorkspaceGraph> {
    return (await this.request("graph")) as WorkflowWorkspaceGraph;
  }

  async definition(input: {
    readonly path: string;
    readonly position: { readonly line: number; readonly character: number };
  }): Promise<WorkflowDefinitionTarget | undefined> {
    const result = await this.request("definition", input);
    return result === null ? undefined : (result as WorkflowDefinitionTarget);
  }

  openEditorDocument(input: SpecdEditorDocumentInput): Promise<void> {
    this.editorDocuments.set(input.path, input);
    return this.notify("editor/open", input);
  }

  changeEditorDocument(input: SpecdEditorDocumentInput): Promise<void> {
    const current = this.editorDocuments.get(input.path);
    if (!current || input.version >= current.version)
      this.editorDocuments.set(input.path, input);
    return this.notify("editor/change", input);
  }

  closeEditorDocument(input: {
    readonly path: string;
    readonly version: number;
  }): Promise<void> {
    const current = this.editorDocuments.get(input.path);
    if (!current || input.version >= current.version)
      this.editorDocuments.delete(input.path);
    return this.notify("editor/close", input);
  }

  async editorAnalysis(input: {
    readonly path: string;
    readonly version?: number;
  }): Promise<SpecdEditorAnalysis> {
    return (await this.request(
      "editor/analysis",
      input,
    )) as SpecdEditorAnalysis;
  }

  async editorDefinition(
    input: SpecdEditorDefinitionInput,
  ): Promise<SpecdEditorDefinition | undefined> {
    const result = await this.request("editor/definition", input);
    return result === null ? undefined : (result as SpecdEditorDefinition);
  }

  async editorHover(
    input: SpecdEditorHoverInput,
  ): Promise<SpecdEditorHover | undefined> {
    const result = await this.request("editor/hover", input);
    return result === null ? undefined : (result as SpecdEditorHover);
  }

  async editorReferences(
    input: SpecdEditorReferencesInput,
  ): Promise<SpecdEditorReferences | undefined> {
    const result = await this.request("editor/references", input);
    return result === null ? undefined : (result as SpecdEditorReferences);
  }

  async editorFormat(
    input: SpecdEditorFormatInput,
  ): Promise<SpecdEditorFormatResult> {
    return (await this.request(
      "editor/format",
      input,
    )) as SpecdEditorFormatResult;
  }

  async status(input: { readonly target: string }): Promise<SpecdStatus> {
    return (await this.request("status", input)) as SpecdStatus;
  }

  async health(): Promise<{
    readonly ready: boolean;
    readonly pid: number;
    readonly root: string;
    readonly endpoint: string;
    readonly protocolVersion: number;
    readonly build?: {
      readonly entrypoint: string;
      readonly mtimeMs: number;
    } | null;
    readonly buildId?: string;
    readonly watching: boolean;
    readonly workspaceVersion: number;
    readonly indexedArtifacts: number;
    readonly referenceCount: number;
    readonly diagnosticCount: number;
    readonly memory: {
      readonly rssBytes: number;
      readonly heapUsedBytes: number;
      readonly externalBytes: number;
      readonly arrayBuffersBytes: number;
    };
  }> {
    return (await this.request("health")) as {
      readonly ready: boolean;
      readonly pid: number;
      readonly root: string;
      readonly endpoint: string;
      readonly protocolVersion: number;
      readonly build?: {
        readonly entrypoint: string;
        readonly mtimeMs: number;
      } | null;
      readonly buildId?: string;
      readonly watching: boolean;
      readonly workspaceVersion: number;
      readonly indexedArtifacts: number;
      readonly referenceCount: number;
      readonly diagnosticCount: number;
      readonly memory: {
        readonly rssBytes: number;
        readonly heapUsedBytes: number;
        readonly externalBytes: number;
        readonly arrayBuffersBytes: number;
      };
    };
  }

  notifyFilesCreated(paths: readonly string[]): Promise<void> {
    return this.notify("files/created", { paths });
  }

  notifyFilesChanged(paths: readonly string[]): Promise<void> {
    return this.notify("files/changed", { paths });
  }

  notifyFilesDeleted(paths: readonly string[]): Promise<void> {
    return this.notify("files/deleted", { paths });
  }

  /** Reconnect explicitly; no pending request or notification is replayed. */
  async reconnect(): Promise<void> {
    const current = this.connection;
    this.connection = undefined;
    if (current && !current.socket.destroyed) current.socket.destroy();
    await this.ensureConnected();
  }

  /** Ask the daemon to stop, wait for its acknowledgement, then close this client. */
  async shutdown(): Promise<void> {
    await this.request("shutdown");
    await this.close();
  }

  /**
   * Stop only the daemon reached by this already-open connection, and only
   * when its health response matches the process identity owned by the caller.
   * This method never reconnects.
   */
  async shutdownIfConnected(expectedPid: number): Promise<boolean> {
    const connection = this.connection;
    if (!connection || connection.closed || connection.socket.destroyed)
      return false;
    try {
      const health = await this.sendRequest(connection, "health");
      if (!isRecord(health) || health.pid !== expectedPid) return false;
      await this.sendRequest(connection, "shutdown");
      await this.close();
      return true;
    } catch {
      return false;
    }
  }

  /** Close only this client connection. */
  async close(): Promise<void> {
    this.isClosed = true;
    const connection = this.connection;
    this.connection = undefined;
    if (!connection || connection.socket.destroyed) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        connection.socket.destroy();
        resolve();
      }, 500);
      connection.socket.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
      connection.socket.end();
    });
  }

  private async request(method: string, params?: unknown): Promise<unknown> {
    const connection = await this.ensureConnected();
    return this.sendRequest(connection, method, params);
  }

  private async notify(method: string, params: unknown): Promise<void> {
    const connection = await this.ensureConnected();
    const request = {
      jsonrpc: "2.0",
      protocolVersion: SPEC_D_PROTOCOL_VERSION,
      method,
      params,
    };
    await this.write(connection, request);
  }

  private async ensureConnected(): Promise<ClientConnection> {
    if (this.isClosed)
      throw new SpecdConnectionError("specd client is closed.");
    if (
      this.connection &&
      !this.connection.closed &&
      !this.connection.socket.destroyed
    )
      return this.connection;
    if (this.connecting) return this.connecting;
    this.connecting = this.connectWithRetries().finally(() => {
      this.connecting = undefined;
    });
    return this.connecting;
  }

  private async connectWithRetries(): Promise<ClientConnection> {
    const attempts = Math.max(1, this.options.reconnectAttempts ?? 4);
    let latestError: Error = new SpecdConnectionError(
      "Unable to connect to specd.",
    );
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) {
        const base = this.options.reconnectDelayMs ?? 30;
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(base * 2 ** (attempt - 1), 500)),
        );
      }
      let opening: ClientConnection | undefined;
      try {
        const connection = await this.openConnection();
        opening = connection;
        this.connection = connection;
        const result = await this.sendRequest(connection, "initialize", {
          protocolVersion: SPEC_D_PROTOCOL_VERSION,
        });
        const requiredMethods = [
          "check",
          "references",
          "graph",
          "definition",
          "status",
          "health",
          "editor/analysis",
          "editor/definition",
          "editor/hover",
          "editor/format",
          "shutdown",
        ];
        const requiredNotifications = [
          "files/created",
          "files/changed",
          "files/deleted",
          "editor/open",
          "editor/change",
          "editor/close",
        ];
        const metadata = isRecord(result) ? result : undefined;
        const methods = Array.isArray(metadata?.methods)
          ? metadata.methods
          : [];
        const notifications = Array.isArray(metadata?.notifications)
          ? metadata.notifications
          : [];
        const compatible =
          metadata?.protocolVersion === SPEC_D_PROTOCOL_VERSION &&
          metadata.root === this.root &&
          requiredMethods.every((method) => methods.includes(method)) &&
          requiredNotifications.every((method) =>
            notifications.includes(method),
          );
        if (!compatible) {
          connection.socket.destroy();
          throw new SpecdProtocolCompatibilityError(
            "specd is live but lacks required editor RPC methods or notifications; the existing daemon was left running.",
          );
        }
        this.supportedMethods = new Set(
          methods.filter(
            (method): method is string => typeof method === "string",
          ),
        );
        await this.replayEditorDocuments(connection);
        return connection;
      } catch (error) {
        latestError = asError(error);
        opening?.socket.destroy();
        if (this.connection?.socket.destroyed) this.connection = undefined;
        if (error instanceof SpecdProtocolCompatibilityError) throw error;
      }
    }
    throw new SpecdConnectionError(
      `Unable to connect to specd after ${attempts} attempts.`,
      {
        cause: latestError,
      },
    );
  }

  private async replayEditorDocuments(
    connection: ClientConnection,
  ): Promise<void> {
    for (const document of this.editorDocuments.values()) {
      await this.write(connection, {
        jsonrpc: "2.0",
        protocolVersion: SPEC_D_PROTOCOL_VERSION,
        method: "editor/open",
        params: document,
      });
    }
  }

  private openConnection(): Promise<ClientConnection> {
    const socket = createConnection(this.endpoint);
    const connection: ClientConnection = {
      socket,
      decoder: new JsonLineFrameDecoder(),
      pending: new Map(),
      closed: false,
    };
    const timeoutMs = this.options.connectTimeoutMs ?? 2_000;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new SpecdConnectionError("Timed out connecting to specd."));
      }, timeoutMs);
      const cleanup = () => clearTimeout(timer);
      socket.once("connect", () => {
        cleanup();
        resolve(connection);
      });
      socket.once("error", (error) => {
        cleanup();
        reject(
          new SpecdConnectionError("Connection to specd failed.", {
            cause: error,
          }),
        );
      });
      socket.on("data", (chunk: Buffer) => this.onData(connection, chunk));
      socket.on("end", () => socket.end());
      socket.on("close", () => this.onClose(connection));
      socket.on("error", () => undefined);
    });
  }

  private onData(connection: ClientConnection, chunk: Buffer): void {
    let frames: Buffer[];
    try {
      frames = connection.decoder.push(chunk);
    } catch (error) {
      connection.socket.destroy(asError(error));
      return;
    }
    for (const frame of frames) {
      let response: unknown;
      try {
        response = JSON.parse(frame.toString("utf8")) as unknown;
      } catch {
        connection.socket.destroy(
          new SpecdConnectionError("specd sent malformed JSON."),
        );
        return;
      }
      if (
        !isRecord(response) ||
        response.jsonrpc !== "2.0" ||
        !Object.hasOwn(response, "id")
      ) {
        connection.socket.destroy(
          new SpecdConnectionError("specd sent an invalid JSON-RPC response."),
        );
        return;
      }
      if (
        response.protocolVersion !== SPEC_D_PROTOCOL_VERSION ||
        typeof response.workspaceVersion !== "number"
      ) {
        connection.socket.destroy(
          new SpecdConnectionError(
            "specd response omitted the negotiated version.",
          ),
        );
        return;
      }
      const responseId = response.id;
      if (
        responseId !== null &&
        typeof responseId !== "string" &&
        typeof responseId !== "number"
      ) {
        connection.socket.destroy(
          new SpecdConnectionError("specd response used an invalid id."),
        );
        return;
      }
      const pending = connection.pending.get(responseId);
      if (!pending) continue;
      connection.pending.delete(responseId);
      clearTimeout(pending.timer);
      this.currentWorkspaceVersion = response.workspaceVersion;
      if (isRecord(response.error)) {
        pending.reject(
          new SpecdRpcError(
            typeof response.error.code === "number"
              ? response.error.code
              : -32603,
            typeof response.error.message === "string"
              ? response.error.message
              : "specd returned an unspecified error.",
            response.error.data,
          ),
        );
      } else if (
        !isRecord(response.result) ||
        response.result.workspaceVersion !== response.workspaceVersion ||
        !Object.hasOwn(response.result, "data")
      ) {
        pending.reject(
          new SpecdConnectionError("specd result envelope is invalid."),
        );
      } else {
        pending.resolve(response.result.data);
      }
    }
  }

  private onClose(connection: ClientConnection): void {
    connection.closed = true;
    const error = new SpecdConnectionError(
      "Connection to specd closed before a response; the last request may have completed.",
    );
    for (const pending of connection.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    connection.pending.clear();
    if (this.connection === connection) this.connection = undefined;
  }

  private async sendRequest(
    connection: ClientConnection,
    method: string,
    params?: unknown,
  ): Promise<unknown> {
    const id = this.nextId++;
    const request = {
      jsonrpc: "2.0",
      id,
      protocolVersion: SPEC_D_PROTOCOL_VERSION,
      method,
      ...(params === undefined ? {} : { params }),
    };
    const timeoutMs = this.options.requestTimeoutMs ?? 10_000;
    const response = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        connection.pending.delete(id);
        reject(new SpecdConnectionError(`specd request timed out: ${method}`));
      }, timeoutMs);
      connection.pending.set(id, { resolve, reject, timer });
    });
    try {
      await this.write(connection, request);
    } catch (error) {
      const pending = connection.pending.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        connection.pending.delete(id);
        pending.reject(
          new SpecdConnectionError(
            "Failed to write request to specd; outcome is unknown.",
            { cause: error },
          ),
        );
      }
    }
    return response;
  }

  private async write(
    connection: ClientConnection,
    request: unknown,
  ): Promise<void> {
    if (connection.closed || connection.socket.destroyed)
      throw new SpecdConnectionError("specd connection is closed.");
    const content = JSON.stringify(request);
    const frame = `${content}\n`;
    if (Buffer.byteLength(frame, "utf8") > SPEC_D_MAX_FRAME_BYTES)
      throw new SpecdConnectionError("Request exceeds the 16 MiB frame limit.");
    await new Promise<void>((resolve, reject) => {
      connection.socket.write(frame, (error) =>
        error ? reject(error) : resolve(),
      );
    });
  }
}
