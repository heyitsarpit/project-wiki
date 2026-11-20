import { configureRecordsDir } from "./records-dir.js";
import { specdBuildId } from "./specd-build.js";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { chmod, lstat, unlink } from "node:fs/promises";
import {
  createServer,
  createConnection,
  type Server,
  type Socket,
} from "node:net";
import { extname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Schema } from "effect";

import {
  WorkflowRequestSchema,
  queryResultForExecution,
} from "./workflow-application.js";
import {
  executeWorkflowQueryAgainstChecked,
  validateWorkflowQueryRequest,
} from "./workflow-query-service.js";

import { readCheckedRepositorySnapshot } from "./checked-repository.js";
import {
  SpecdEditorSession,
  type SpecdEditorDocumentInput,
  type SpecdEditorFormatInput,
  type SpecdEditorHoverInput,
  type SpecdEditorDefinitionInput,
} from "./specd-editor.js";
import { WorkflowDocumentAnalysisService } from "./vscode/document-analysis.js";
import { resolveWorkflowDefinitionFromAnalysis } from "./vscode/definition.js";
import {
  getEpicProgressDetail,
  getTaskReadinessDetail,
} from "./repository-graph.js";
import {
  normalizeRpcError,
  parseJsonRpcFrame,
  decodeJsonRpcRequest,
  JsonLineFrameDecoder,
  rpcErrorResponse,
  rpcResultResponse,
  SpecdRpcError,
  SPEC_D_BATCH_FALLBACK_BYTES_PER_ITEM,
  SPEC_D_MAX_BATCH_ITEMS,
  SPEC_D_MAX_FRAME_BYTES,
  SPEC_D_MAX_SINGLE_ID_BYTES,
  SPEC_D_PROTOCOL_VERSION,
  isRecord,
  type JsonRpcId,
} from "./specd-protocol.js";
import {
  resolveSpecdEndpoint,
  type ResolvedSpecdEndpoint,
} from "./specd-endpoint.js";
import {
  WorkflowWorkspace,
  type WorkflowWorkspaceOptions,
} from "./workflow-workspace.js";

interface ConnectionState {
  readonly socket: Socket;
  readonly decoder: JsonLineFrameDecoder;
  readonly editor: SpecdEditorSession;
  initialized: boolean;
  queue: Promise<void>;
}

export interface SpecdServerOptions {
  readonly workspaceOptions?: WorkflowWorkspaceOptions;
  readonly startWatching?: boolean;
  readonly drainTimeoutMs?: number;
  /** Compatibility flag used by packaged extension launchers. */
  readonly extensionChild?: boolean;
}

export interface SpecdServer {
  readonly root: string;
  readonly endpoint: string;
  readonly workspace: WorkflowWorkspace;
  close(): Promise<void>;
}

interface LifetimeLock {
  release(): Promise<void>;
}

export interface SpecdServerStartupDependencies {
  readonly acquireUnixLifetimeLock: typeof acquireUnixLifetimeLock;
  readonly removeVerifiedStaleSocket: typeof removeVerifiedStaleSocket;
}

function nodeCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : undefined;
}

function isMissing(error: unknown): boolean {
  return nodeCode(error) === "ENOENT";
}

async function acquireUnixLifetimeLock(
  endpoint: ResolvedSpecdEndpoint,
): Promise<LifetimeLock> {
  const userIdentity =
    process.getuid?.().toString() ?? process.env.USERNAME ?? "user";
  const ownerKey = createHash("sha256")
    .update(userIdentity)
    .update("\0")
    .update(endpoint.root)
    .digest("hex");
  const portBase = 49_152;
  const portCount = 16_384;
  const maxCandidates = 256;
  const firstPort = Number.parseInt(ownerKey.slice(0, 4), 16) % portCount;

  for (let offset = 0; offset < maxCandidates; offset += 1) {
    const port = portBase + ((firstPort + offset) % portCount);
    const lockServer = createServer((socket) => {
      socket.end(`${ownerKey}\n`);
    });
    try {
      await listenOnLoopback(lockServer, port);
    } catch (error) {
      if (nodeCode(error) !== "EADDRINUSE") throw error;
      const probe = await probeUnixLifetimeLock(port);
      if (probe.kind === "owner" && probe.ownerKey === ownerKey)
        throw new SpecdRpcError(
          -32001,
          "A specd daemon or startup owns this repository endpoint.",
        );
      if (probe.kind === "unidentified")
        throw new Error(
          "Could not identify the existing loopback specd reservation; preserving the endpoint.",
        );
      // A different endpoint owns this candidate, or it became vacant while probing.
      continue;
    }
    let released = false;
    return {
      async release() {
        if (released) return;
        released = true;
        await new Promise<void>((resolve) => {
          if (!lockServer.listening) return resolve();
          lockServer.close(() => resolve());
        });
      },
    };
  }

  throw new Error(
    "Could not reserve a loopback port for specd endpoint ownership.",
  );
}

function listenOnLoopback(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host: "127.0.0.1", port, exclusive: true });
  });
}

type UnixLifetimeLockProbe =
  | { readonly kind: "owner"; readonly ownerKey: string }
  | { readonly kind: "unidentified" }
  | { readonly kind: "vacant" };

function probeUnixLifetimeLock(port: number): Promise<UnixLifetimeLockProbe> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let completed = false;
    let response = "";
    const finish = (result: UnixLifetimeLockProbe) => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ kind: "unidentified" }), 250);
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      response += chunk;
      const lineEnd = response.indexOf("\n");
      if (lineEnd >= 0) {
        const ownerKey = response.slice(0, lineEnd);
        finish(
          /^[a-f0-9]{64}$/.test(ownerKey)
            ? { kind: "owner", ownerKey }
            : { kind: "unidentified" },
        );
      } else if (response.length > 128) {
        finish({ kind: "unidentified" });
      }
    });
    socket.once("error", (error) => {
      const code = nodeCode(error);
      finish(
        code === "ECONNREFUSED" || code === "ENOENT"
          ? { kind: "vacant" }
          : { kind: "unidentified" },
      );
    });
  });
}

async function acquirePipeLifetimeLock(
  endpoint: ResolvedSpecdEndpoint,
): Promise<LifetimeLock> {
  const lockAddress = endpoint.lockAddress;
  if (!lockAddress)
    throw new Error("Named-pipe daemon lock address is missing.");
  const lockServer = createServer((socket) => socket.destroy());
  try {
    await listen(lockServer, lockAddress);
  } catch (error) {
    if (nodeCode(error) === "EADDRINUSE")
      throw new SpecdRpcError(
        -32001,
        "A specd startup or daemon owns this repository endpoint.",
      );
    throw error;
  }
  let released = false;
  return {
    async release() {
      if (released) return;
      released = true;
      await new Promise<void>((resolve) => {
        if (!lockServer.listening) return resolve();
        lockServer.close(() => resolve());
      });
    },
  };
}

function probeEndpoint(address: string, timeoutMs = 250): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(address);
    let completed = false;
    const finish = (live: boolean, error?: unknown) => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(live);
    };
    const timer = setTimeout(
      () =>
        finish(
          false,
          new Error(
            "Could not determine whether the existing specd endpoint is live.",
          ),
        ),
      timeoutMs,
    );
    socket.once("connect", () => finish(true));
    socket.once("error", (error) => {
      if (nodeCode(error) === "ECONNREFUSED" || nodeCode(error) === "ENOENT")
        finish(false);
      else finish(false, error);
    });
  });
}

async function removeVerifiedStaleSocket(
  endpoint: ResolvedSpecdEndpoint,
): Promise<void> {
  let details;
  try {
    details = await lstat(endpoint.address);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  if (
    !details.isSocket() ||
    (process.getuid && details.uid !== process.getuid())
  ) {
    throw new Error(
      "specd endpoint exists but is not a verified owned Unix socket; preserving it.",
    );
  }
  if (await probeEndpoint(endpoint.address)) {
    throw new SpecdRpcError(
      -32001,
      "A specd daemon is already listening at this endpoint.",
    );
  }
  let current;
  try {
    current = await lstat(endpoint.address);
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  if (
    !current.isSocket() ||
    current.dev !== details.dev ||
    current.ino !== details.ino
  ) {
    throw new Error(
      "specd endpoint changed during stale-socket verification; preserving it.",
    );
  }
  await unlink(endpoint.address);
}

function validRelativePath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.includes("\\") || value.includes("\0") || isAbsolute(value))
    return false;
  if (/^[A-Za-z]:/.test(value)) return false;
  return value
    .split("/")
    .every(
      (segment) => segment.length > 0 && segment !== "." && segment !== "..",
    );
}

function paramsObject(value: unknown): Record<string, unknown> {
  if (!isRecord(value))
    throw new SpecdRpcError(-32602, "Invalid params: expected an object.");
  return value;
}

function requireString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new SpecdRpcError(
      -32602,
      `Invalid params: ${name} must be a non-empty string.`,
    );
  return value;
}

function editorDocumentInput(value: unknown): SpecdEditorDocumentInput {
  const params = paramsObject(value);
  const version = params.version;
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 0
  )
    throw new SpecdRpcError(
      -32602,
      "Invalid params: version must be a non-negative safe integer.",
    );
  if (typeof params.text !== "string")
    throw new SpecdRpcError(-32602, "Invalid params: text must be a string.");
  return {
    path: requireString(params.path, "path"),
    version,
    text: params.text,
  };
}

function editorCloseInput(value: unknown): { path: string; version: number } {
  const params = paramsObject(value);
  const version = params.version;
  if (
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 0
  )
    throw new SpecdRpcError(
      -32602,
      "Invalid params: version must be a non-negative safe integer.",
    );
  return { path: requireString(params.path, "path"), version };
}

function editorPathAndVersion(value: unknown): {
  readonly path: string;
  readonly version?: number;
} {
  const params = paramsObject(value);
  const version = params.version;
  if (
    version !== undefined &&
    (typeof version !== "number" ||
      !Number.isSafeInteger(version) ||
      version < 0)
  )
    throw new SpecdRpcError(
      -32602,
      "Invalid params: version must be a non-negative safe integer.",
    );
  return {
    path: requireString(params.path, "path"),
    ...(version === undefined ? {} : { version }),
  };
}

function editorPosition(value: unknown): {
  readonly line: number;
  readonly character: number;
} {
  if (!isRecord(value))
    throw new SpecdRpcError(
      -32602,
      "Invalid params: position must contain line and character.",
    );
  const { line, character } = value;
  if (
    typeof line !== "number" ||
    !Number.isSafeInteger(line) ||
    line < 0 ||
    typeof character !== "number" ||
    !Number.isSafeInteger(character) ||
    character < 0
  )
    throw new SpecdRpcError(
      -32602,
      "Invalid params: position line and character must be non-negative integers.",
    );
  return { line, character };
}

function editorDefinitionInput(value: unknown): SpecdEditorDefinitionInput {
  const params = paramsObject(value);
  return {
    ...editorPathAndVersion(params),
    position: editorPosition(params.position),
  };
}

function editorHoverInput(value: unknown): SpecdEditorHoverInput {
  return editorDefinitionInput(value);
}

function editorFormatInput(value: unknown): SpecdEditorFormatInput {
  const params = paramsObject(value);
  const tabSize = params.tabSize;
  if (
    typeof tabSize !== "number" ||
    !Number.isSafeInteger(tabSize) ||
    tabSize < 1
  )
    throw new SpecdRpcError(
      -32602,
      "Invalid params: tabSize must be a positive safe integer.",
    );
  return { ...editorPathAndVersion(params), tabSize };
}

function requirePaths(value: unknown): readonly string[] {
  const params = paramsObject(value);
  if (!Array.isArray(params.paths) || params.paths.length > 10_000)
    throw new SpecdRpcError(
      -32602,
      "Invalid params: paths must be an array of at most 10000 paths.",
    );
  if (!params.paths.every(validRelativePath))
    throw new SpecdRpcError(
      -32602,
      "Invalid params: paths must be root-relative POSIX paths.",
    );
  return params.paths;
}

function requestId(value: unknown): JsonRpcId {
  if (!isRecord(value) || !Object.hasOwn(value, "id")) return null;
  const id = value.id;
  return id === null || typeof id === "string" || typeof id === "number"
    ? id
    : null;
}

function currentWorkspaceVersion(workspace: WorkflowWorkspace): number {
  return workspace.version;
}

async function definitionAt(
  workspace: WorkflowWorkspace,
  paramsValue: unknown,
) {
  const params = paramsObject(paramsValue);
  const path = requireString(params.path, "path");
  if (
    !validRelativePath(path) ||
    ![".spec", ".plan", ".task", ".log"].includes(extname(path))
  )
    throw new SpecdRpcError(
      -32602,
      "Invalid params: path must be a repository artifact path.",
    );
  if (!isRecord(params.position))
    throw new SpecdRpcError(
      -32602,
      "Invalid params: position must contain line and character.",
    );
  const line = params.position.line;
  const character = params.position.character;
  if (
    typeof line !== "number" ||
    !Number.isInteger(line) ||
    line < 0 ||
    typeof character !== "number" ||
    !Number.isInteger(character) ||
    character < 0
  ) {
    throw new SpecdRpcError(
      -32602,
      "Invalid params: position line and character must be non-negative integers.",
    );
  }
  const checked = workspace.getCheckedRepositorySnapshot();
  const checkedData = readCheckedRepositorySnapshot(checked);
  const source = checkedData?.sourceSnapshot.contents.get(path);
  if (source === undefined) return undefined;
  const service = new WorkflowDocumentAnalysisService();
  const analysis = service.analyze({
    uri: pathToFileURL(resolve(workspace.root, ...path.split("/"))).toString(),
    path,
    version: workspace.version,
    source,
  });
  return resolveWorkflowDefinitionFromAnalysis(
    workspace.root,
    analysis,
    { line, character },
    checked,
    service,
    () => workspace.version,
  );
}

function statusForTarget(workspace: WorkflowWorkspace, targetValue: unknown) {
  const target = requireString(targetValue, "target");
  const snapshot = workspace.snapshot;
  const checked = workspace.getCheckedRepositorySnapshot();
  const task = /^@task\.([^.]+)\.(T\d+(?:[A-Za-z]\d*)*)$/.exec(target);
  if (task) {
    const readiness = getTaskReadinessDetail(checked, task[1]!, task[2]!);
    if (!readiness)
      throw new SpecdRpcError(
        -32004,
        `Task status target does not resolve: ${target}`,
      );
    return {
      kind: "task" as const,
      target,
      status: readiness.task.status,
      ready: readiness.ready,
      reasons: readiness.reasons,
      unresolvedBlockers: readiness.unresolvedBlockers,
      epicId: readiness.epicId,
      phaseId: readiness.phaseId,
      filePath: readiness.filePath,
    };
  }
  const epicId = /^@epic\.([A-Za-z][A-Za-z0-9_-]*)$/.exec(target)?.[1];
  if (epicId) {
    const matches = snapshot.discovery.epics.filter(
      ({ model }) => model.id === epicId,
    );
    if (matches.length !== 1)
      throw new SpecdRpcError(
        -32004,
        `Epic status target does not resolve uniquely: ${target}`,
      );
    const epic = matches[0]!.model;
    const progress = getEpicProgressDetail(checked, epic.id);
    return {
      kind: "epic" as const,
      target,
      status: epic.status,
      progress,
    };
  }
  throw new SpecdRpcError(
    -32602,
    "Invalid params: target must be an @task.Epic.T1 or @epic.Epic reference.",
  );
}

/** Which build this daemon runs: lets an editor replace a daemon left over from an older install. */
const daemonBuild = (() => {
  const entrypoint = process.argv[1];
  if (!entrypoint) return null;
  try {
    const path = resolve(entrypoint);
    return { entrypoint: path, mtimeMs: statSync(path).mtimeMs };
  } catch {
    return null;
  }
})();

function healthOf(workspace: WorkflowWorkspace, endpoint: string) {
  const snapshot = workspace.snapshot;
  const memory = process.memoryUsage();
  return {
    ready: true,
    pid: process.pid,
    root: snapshot.root,
    endpoint,
    protocolVersion: SPEC_D_PROTOCOL_VERSION,
    build: daemonBuild,
    buildId: specdBuildId,
    watching:
      workspace.activeWatcherCount > 0 &&
      workspace.lastWatcherError === undefined,
    workspaceVersion: snapshot.version,
    indexedArtifacts:
      snapshot.discovery.plans.length +
      snapshot.discovery.epics.length +
      snapshot.discovery.phases.length +
      snapshot.discovery.specs.length,
    referenceCount: snapshot.references.length,
    diagnosticCount: snapshot.diagnostics.length,
    memory: {
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      externalBytes: memory.external,
      arrayBuffersBytes: memory.arrayBuffers,
    },
  };
}

function listen(server: Server, endpoint: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(endpoint);
  });
}

function safeErrorId(value: unknown): JsonRpcId {
  try {
    return requestId(value);
  } catch {
    return null;
  }
}

function serializedIdBytes(id: JsonRpcId): number {
  return Buffer.byteLength(JSON.stringify(id) ?? "null", "utf8");
}

const defaultStartupDependencies: SpecdServerStartupDependencies = {
  acquireUnixLifetimeLock,
  removeVerifiedStaleSocket,
};

export function startSpecdServer(
  rootDirectory: string,
  options: SpecdServerOptions = {},
): Promise<SpecdServer> {
  configureRecordsDir(rootDirectory);
  return startSpecdServerWithDependencies(
    rootDirectory,
    options,
    defaultStartupDependencies,
  );
}

/** Internal ownership seam used to verify stale-socket startup ordering. */
export async function startSpecdServerWithDependencies(
  rootDirectory: string,
  options: SpecdServerOptions,
  dependencies: SpecdServerStartupDependencies,
): Promise<SpecdServer> {
  const endpoint = await resolveSpecdEndpoint(rootDirectory);
  let lifetimeLock: LifetimeLock | undefined;
  let socketIdentity:
    | { readonly dev: number; readonly ino: number }
    | undefined;
  let workspace: WorkflowWorkspace | undefined;
  if (endpoint.transport === "unix") {
    lifetimeLock = await dependencies.acquireUnixLifetimeLock(endpoint);
    try {
      await dependencies.removeVerifiedStaleSocket(endpoint);
    } catch (error) {
      await lifetimeLock?.release();
      throw error;
    }
  } else {
    lifetimeLock = await acquirePipeLifetimeLock(endpoint);
  }

  try {
    workspace = await WorkflowWorkspace.open(
      endpoint.root,
      options.workspaceOptions,
    );
    if (options.startWatching) await workspace.startWatching();
  } catch (error) {
    await lifetimeLock?.release();
    throw error;
  }

  const ownedWorkspace = workspace;
  const sockets = new Set<ConnectionState>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const connection: ConnectionState = {
      socket,
      decoder: new JsonLineFrameDecoder(),
      editor: new SpecdEditorSession(ownedWorkspace),
      initialized: false,
      queue: Promise.resolve(),
    };
    sockets.add(connection);
    socket.on("data", (chunk: Buffer) => {
      try {
        for (const frame of connection.decoder.push(chunk)) {
          connection.queue = connection.queue
            .then(() => processFrame(connection, frame))
            .catch(() => {
              socket.destroy();
            });
        }
      } catch {
        socket.destroy();
      }
    });
    socket.on("end", () => {
      const partial = connection.decoder.finish();
      if (partial) {
        connection.queue = connection.queue
          .then(() =>
            sendResponse(
              connection,
              rpcErrorResponse(
                null,
                {
                  code: -32700,
                  message: "Parse error: incomplete newline-framed message.",
                },
                currentWorkspaceVersion(ownedWorkspace),
              ),
            ),
          )
          .then(
            () => new Promise<void>((resolve) => socket.end(() => resolve())),
          )
          .catch(() => {
            socket.destroy();
          });
      } else {
        connection.queue = connection.queue
          .then(
            () => new Promise<void>((resolve) => socket.end(() => resolve())),
          )
          .catch(() => {
            socket.destroy();
          });
      }
    });
    socket.on("error", () => undefined);
    socket.on("close", () => sockets.delete(connection));
  });

  async function sendResponse(
    connection: ConnectionState,
    payload: string,
    id: JsonRpcId = null,
    batch = false,
  ): Promise<void> {
    const frame = `${payload}\n`;
    if (Buffer.byteLength(frame, "utf8") > SPEC_D_MAX_FRAME_BYTES) {
      const currentVersion = currentWorkspaceVersion(ownedWorkspace);
      const error = {
        code: -32603,
        message: batch
          ? "Batch result exceeds the 16 MiB frame limit."
          : "Result exceeds the 16 MiB frame limit.",
      };
      const fallbackPayload = batch
        ? JSON.stringify(
            (JSON.parse(payload) as unknown[]).map(
              (response) =>
                JSON.parse(
                  rpcErrorResponse(
                    safeErrorId(response),
                    error,
                    currentVersion,
                  ),
                ) as unknown,
            ),
          )
        : rpcErrorResponse(id, error, currentVersion);
      const fallback = `${fallbackPayload}\n`;
      if (Buffer.byteLength(fallback, "utf8") > SPEC_D_MAX_FRAME_BYTES) {
        connection.socket.destroy();
        return;
      }
      if (!connection.socket.destroyed) {
        await new Promise<void>((resolve) =>
          connection.socket.write(fallback, () => resolve()),
        );
      }
      return;
    }
    if (!connection.socket.destroyed) {
      await new Promise<void>((resolve, reject) => {
        connection.socket.write(frame, (error) =>
          error ? reject(error) : resolve(),
        );
      });
    }
  }

  let closing = false;
  let shutdownRequested = false;
  let closePromise: Promise<void> | undefined;

  async function processFrame(
    connection: ConnectionState,
    frame: Buffer,
  ): Promise<void> {
    let parsed: unknown;
    try {
      parsed = parseJsonRpcFrame(frame);
    } catch (error) {
      await sendResponse(
        connection,
        rpcErrorResponse(
          null,
          normalizeRpcError(error),
          currentWorkspaceVersion(ownedWorkspace),
        ),
      );
      return;
    }
    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        await sendResponse(
          connection,
          rpcErrorResponse(
            null,
            { code: -32600, message: "Invalid Request: empty batch." },
            currentWorkspaceVersion(ownedWorkspace),
          ),
        );
        return;
      }
      if (parsed.length > SPEC_D_MAX_BATCH_ITEMS) {
        await sendResponse(
          connection,
          rpcErrorResponse(
            null,
            {
              code: -32600,
              message: `Invalid Request: batch exceeds ${SPEC_D_MAX_BATCH_ITEMS} items.`,
            },
            currentWorkspaceVersion(ownedWorkspace),
          ),
        );
        return;
      }
      const batchIdBytes = parsed.reduce((total, item) => {
        if (!isRecord(item) || !Object.hasOwn(item, "id")) return total;
        return total + Buffer.byteLength(JSON.stringify(safeErrorId(item)));
      }, 0);
      if (
        batchIdBytes >
        SPEC_D_MAX_FRAME_BYTES -
          parsed.length * SPEC_D_BATCH_FALLBACK_BYTES_PER_ITEM
      ) {
        await sendResponse(
          connection,
          rpcErrorResponse(
            null,
            {
              code: -32600,
              message:
                "Invalid Request: batch response IDs exceed the frame budget.",
            },
            currentWorkspaceVersion(ownedWorkspace),
          ),
        );
        return;
      }
      const responses: unknown[] = [];
      for (const item of parsed) {
        const response = await processRequest(connection, item);
        if (response) responses.push(JSON.parse(response) as unknown);
      }
      if (responses.length > 0)
        await sendResponse(connection, JSON.stringify(responses), null, true);
    } else {
      const response = await processRequest(connection, parsed);
      if (response)
        await sendResponse(connection, response, safeErrorId(parsed));
    }
    if (shutdownRequested) {
      shutdownRequested = false;
      closing = true;
      setImmediate(() => void close());
    }
  }

  async function processRequest(
    connection: ConnectionState,
    value: unknown,
  ): Promise<string | undefined> {
    if (
      isRecord(value) &&
      Object.hasOwn(value, "id") &&
      serializedIdBytes(safeErrorId(value)) > SPEC_D_MAX_SINGLE_ID_BYTES
    ) {
      return rpcErrorResponse(
        null,
        {
          code: -32600,
          message:
            "Invalid Request: response ID exceeds the single-request frame budget.",
        },
        currentWorkspaceVersion(ownedWorkspace),
      );
    }
    let request;
    try {
      request = decodeJsonRpcRequest(value);
    } catch (error) {
      return rpcErrorResponse(
        safeErrorId(value),
        normalizeRpcError(error),
        currentWorkspaceVersion(ownedWorkspace),
      );
    }
    const isNotification = !Object.hasOwn(request, "id");
    const id = isNotification ? null : request.id!;
    const errorResponse = (error: unknown) =>
      isNotification
        ? undefined
        : rpcErrorResponse(
            id,
            normalizeRpcError(error),
            currentWorkspaceVersion(ownedWorkspace),
          );

    if (request.protocolVersion !== SPEC_D_PROTOCOL_VERSION) {
      return errorResponse(
        new SpecdRpcError(
          -32002,
          `Unsupported protocol version; expected ${SPEC_D_PROTOCOL_VERSION}.`,
          {
            supportedVersions: [SPEC_D_PROTOCOL_VERSION],
          },
        ),
      );
    }
    if (request.method === "initialize") {
      if (isNotification) return undefined;
      try {
        const params = paramsObject(request.params);
        if (params.protocolVersion !== SPEC_D_PROTOCOL_VERSION)
          throw new SpecdRpcError(
            -32002,
            `Unsupported protocol version; expected ${SPEC_D_PROTOCOL_VERSION}.`,
          );
        connection.initialized = true;
        return rpcResultResponse(
          id,
          {
            protocolVersion: SPEC_D_PROTOCOL_VERSION,
            root: ownedWorkspace.root,
            methods: [
              "check",
              "query/execute",
              "references",
              "graph",
              "definition",
              "status",
              "health",
              "editor/analysis",
              "editor/definition",
              "editor/hover",
              "editor/references",
              "editor/format",
              "shutdown",
            ],
            notifications: [
              "files/created",
              "files/changed",
              "files/deleted",
              "editor/open",
              "editor/change",
              "editor/close",
            ],
            maxFrameBytes: SPEC_D_MAX_FRAME_BYTES,
          },
          currentWorkspaceVersion(ownedWorkspace),
        );
      } catch (error) {
        return errorResponse(error);
      }
    }
    if (!connection.initialized)
      return errorResponse(
        new SpecdRpcError(
          -32000,
          "Initialize this connection before calling methods.",
        ),
      );
    if (closing)
      return errorResponse(
        new SpecdRpcError(-32000, "specd is shutting down."),
      );

    try {
      let result: unknown;
      if (
        request.method === "files/created" ||
        request.method === "files/changed" ||
        request.method === "files/deleted"
      ) {
        if (!isNotification)
          throw new SpecdRpcError(
            -32600,
            "File change methods must be JSON-RPC notifications.",
          );
        const paths = requirePaths(request.params);
        await ownedWorkspace.updateFiles(paths);
        return undefined;
      }
      if (
        request.method === "editor/open" ||
        request.method === "editor/change"
      ) {
        if (!isNotification)
          throw new SpecdRpcError(
            -32600,
            "Editor document methods must be JSON-RPC notifications.",
          );
        const input = editorDocumentInput(request.params);
        if (request.method === "editor/open") connection.editor.open(input);
        else connection.editor.change(input);
        return undefined;
      }
      if (request.method === "editor/close") {
        if (!isNotification)
          throw new SpecdRpcError(
            -32600,
            "Editor document methods must be JSON-RPC notifications.",
          );
        const input = editorCloseInput(request.params);
        connection.editor.close(input.path, input.version);
        return undefined;
      }
      if (request.method === "query/execute") {
        let query;
        try {
          query = Schema.decodeUnknownSync(WorkflowRequestSchema)(
            request.params,
          );
        } catch {
          throw new SpecdRpcError(
            -32602,
            "Invalid params: expected a versioned workflow query request.",
          );
        }
        if (
          query.op !== "query.list" &&
          query.op !== "query.show" &&
          query.op !== "query.next" &&
          query.op !== "query.references"
        )
          throw new SpecdRpcError(
            -32602,
            "Invalid params: expected a single workflow query.",
          );
        if (query.root !== ownedWorkspace.root)
          throw new SpecdRpcError(
            -32602,
            "Invalid params: query root does not match this daemon.",
          );
        const inputError = validateWorkflowQueryRequest(query);
        if (inputError) {
          result = {
            version: 1,
            op: query.op,
            root: query.root,
            ...(query.requestId === undefined
              ? {}
              : { requestId: query.requestId }),
            ok: false,
            error: { code: "INVALID_REQUEST", message: inputError },
          };
        } else {
          const view =
            await ownedWorkspace.reconcileCheckedRepositorySnapshot();
          return isNotification
            ? undefined
            : rpcResultResponse(
                id,
                queryResultForExecution(
                  query,
                  executeWorkflowQueryAgainstChecked(query, view.checked),
                ),
                view.version,
              );
        }
      } else if (request.method === "check") {
        if (request.params !== undefined && request.params !== null)
          throw new SpecdRpcError(
            -32602,
            "Invalid params: check takes no parameters.",
          );
        await ownedWorkspace.reconcileFromDisk();
        result = ownedWorkspace.snapshot.result;
      } else if (request.method === "references") {
        const params =
          request.params === undefined ? {} : paramsObject(request.params);
        if (
          params.sourcePath !== undefined &&
          typeof params.sourcePath !== "string"
        )
          throw new SpecdRpcError(
            -32602,
            "Invalid params: sourcePath must be a string.",
          );
        if (params.target !== undefined && typeof params.target !== "string")
          throw new SpecdRpcError(
            -32602,
            "Invalid params: target must be a string.",
          );
        result = ownedWorkspace.snapshot.references.filter(
          (reference) =>
            (params.sourcePath === undefined ||
              reference.sourcePath === params.sourcePath) &&
            (params.target === undefined || reference.target === params.target),
        );
      } else if (request.method === "graph") {
        if (request.params !== undefined && request.params !== null)
          throw new SpecdRpcError(
            -32602,
            "Invalid params: graph takes no parameters.",
          );
        result = ownedWorkspace.snapshot.graph;
      } else if (request.method === "definition") {
        result = (await definitionAt(ownedWorkspace, request.params)) ?? null;
      } else if (request.method === "editor/analysis") {
        const { path, version } = editorPathAndVersion(request.params);
        result = await connection.editor.analyze(path, version);
      } else if (request.method === "editor/definition") {
        result =
          (await connection.editor.definition(
            editorDefinitionInput(request.params),
          )) ?? null;
      } else if (request.method === "editor/hover") {
        result =
          (await connection.editor.hover(editorHoverInput(request.params))) ??
          null;
      } else if (request.method === "editor/references") {
        result =
          (await connection.editor.references(
            editorDefinitionInput(request.params),
          )) ?? null;
      } else if (request.method === "editor/format") {
        result = connection.editor.format(editorFormatInput(request.params));
      } else if (request.method === "status") {
        const params = paramsObject(request.params);
        result = statusForTarget(ownedWorkspace, params.target);
      } else if (request.method === "health") {
        if (request.params !== undefined && request.params !== null)
          throw new SpecdRpcError(
            -32602,
            "Invalid params: health takes no parameters.",
          );
        result = healthOf(ownedWorkspace, endpoint.address);
      } else if (request.method === "shutdown") {
        if (isNotification) return undefined;
        if (request.params !== undefined && request.params !== null)
          throw new SpecdRpcError(
            -32602,
            "Invalid params: shutdown takes no parameters.",
          );
        result = { accepted: true };
        shutdownRequested = true;
      } else {
        throw new SpecdRpcError(-32601, `Method not found: ${request.method}`);
      }
      return isNotification
        ? undefined
        : rpcResultResponse(
            id,
            result,
            currentWorkspaceVersion(ownedWorkspace),
          );
    } catch (error) {
      return errorResponse(error);
    }
  }

  try {
    await listen(server, endpoint.address);
    if (endpoint.transport === "unix") {
      await chmod(endpoint.address, 0o600);
      const details = await lstat(endpoint.address);
      if (!details.isSocket())
        throw new Error("specd did not create a Unix socket endpoint.");
      socketIdentity = { dev: details.dev, ino: details.ino };
    }
  } catch (error) {
    await new Promise<void>((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
    });
    try {
      ownedWorkspace.close();
    } finally {
      await lifetimeLock?.release();
    }
    if (nodeCode(error) === "EADDRINUSE") {
      if (endpoint.transport === "unix") {
        if (await probeEndpoint(endpoint.address))
          throw new SpecdRpcError(
            -32001,
            "A specd daemon already owns this repository endpoint.",
          );
      }
    }
    throw error;
  }

  async function close(): Promise<void> {
    if (closePromise) return closePromise;
    closing = true;
    closePromise = (async () => {
      const closed = new Promise<void>((resolve) => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
      });
      const drainTimeoutMs = Math.max(0, options.drainTimeoutMs ?? 2_000);
      const deadline = Date.now() + drainTimeoutMs;
      const waitUntilDeadline = (pending: Promise<unknown>) =>
        new Promise<boolean>((resolve) => {
          const timer = setTimeout(
            () => resolve(false),
            Math.max(0, deadline - Date.now()),
          );
          void pending.then(
            () => {
              clearTimeout(timer);
              resolve(true);
            },
            () => {
              clearTimeout(timer);
              resolve(true);
            },
          );
        });
      await waitUntilDeadline(
        Promise.all(
          [...sockets].map((connection) =>
            connection.queue.catch(() => undefined),
          ),
        ),
      );
      for (const connection of sockets) {
        if (!connection.socket.destroyed) connection.socket.end();
      }
      await waitUntilDeadline(closed);
      for (const connection of sockets) connection.socket.destroy();
      try {
        ownedWorkspace.close();
        if (socketIdentity && endpoint.transport === "unix") {
          try {
            const current = await lstat(endpoint.address);
            if (
              current.isSocket() &&
              current.dev === socketIdentity.dev &&
              current.ino === socketIdentity.ino
            ) {
              await unlink(endpoint.address);
            }
          } catch (error) {
            if (!isMissing(error)) throw error;
          }
        }
      } finally {
        await lifetimeLock?.release();
      }
    })();
    return closePromise;
  }

  return {
    root: endpoint.root,
    endpoint: endpoint.address,
    workspace: ownedWorkspace,
    close,
  };
}
