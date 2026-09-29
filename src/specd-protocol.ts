export const SPEC_D_PROTOCOL_VERSION = 1;
export const SPEC_D_MAX_FRAME_BYTES = 16 * 1024 * 1024;
export const SPEC_D_MAX_BATCH_ITEMS = 1_024;
export const SPEC_D_RESPONSE_FALLBACK_RESERVE_BYTES = 256;
export const SPEC_D_MAX_SINGLE_ID_BYTES =
  SPEC_D_MAX_FRAME_BYTES - SPEC_D_RESPONSE_FALLBACK_RESERVE_BYTES;
export const SPEC_D_BATCH_FALLBACK_BYTES_PER_ITEM =
  SPEC_D_RESPONSE_FALLBACK_RESERVE_BYTES;

export type JsonRpcId = string | number | null;

export interface SpecdJsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id?: JsonRpcId;
  readonly method: string;
  readonly protocolVersion?: number;
  readonly params?: unknown;
}

export interface SpecdJsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export class SpecdRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "SpecdRpcError";
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasRequestId(
  value: Record<string, unknown>,
): value is Record<string, unknown> & { readonly id: JsonRpcId } {
  if (!Object.hasOwn(value, "id")) return false;
  const id = value.id;
  if (
    id === null ||
    typeof id === "string" ||
    (typeof id === "number" && Number.isFinite(id))
  )
    return true;
  throw new SpecdRpcError(
    -32600,
    "Invalid Request: id must be a string, number, or null.",
  );
}

export function decodeJsonRpcRequest(value: unknown): SpecdJsonRpcRequest {
  if (
    !isRecord(value) ||
    value.jsonrpc !== "2.0" ||
    typeof value.method !== "string"
  )
    throw new SpecdRpcError(-32600, "Invalid Request.");
  hasRequestId(value);
  if (
    Object.hasOwn(value, "protocolVersion") &&
    typeof value.protocolVersion !== "number"
  ) {
    throw new SpecdRpcError(
      -32600,
      "Invalid Request: protocolVersion must be a number.",
    );
  }
  return value as unknown as SpecdJsonRpcRequest;
}

export function parseJsonRpcFrame(frame: Buffer): unknown {
  try {
    return JSON.parse(frame.toString("utf8")) as unknown;
  } catch {
    throw new SpecdRpcError(-32700, "Parse error.");
  }
}

export function rpcErrorResponse(
  id: JsonRpcId,
  error: SpecdJsonRpcError,
  workspaceVersion?: number,
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    protocolVersion: SPEC_D_PROTOCOL_VERSION,
    ...(workspaceVersion === undefined ? {} : { workspaceVersion }),
    error,
  });
}

export function rpcResultResponse(
  id: JsonRpcId,
  result: unknown,
  workspaceVersion: number,
): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    protocolVersion: SPEC_D_PROTOCOL_VERSION,
    workspaceVersion,
    result: { workspaceVersion, data: result },
  });
}

export function normalizeRpcError(error: unknown): SpecdJsonRpcError {
  if (error instanceof SpecdRpcError)
    return {
      code: error.code,
      message: error.message,
      ...(error.data === undefined ? {} : { data: error.data }),
    };
  return { code: -32603, message: "Internal daemon error." };
}

/** Incrementally splits LF framed JSON-RPC messages without buffering past the cap. */
export class JsonLineFrameDecoder {
  private pending = Buffer.alloc(0);

  push(chunk: Buffer): Buffer[] {
    const frames: Buffer[] = [];
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(0x0a, offset);
      const end = newline < 0 ? chunk.length : newline;
      const part = chunk.subarray(offset, end);
      if (this.pending.length + part.length + 1 > SPEC_D_MAX_FRAME_BYTES)
        throw new SpecdRpcError(-32010, "Frame exceeds the 16 MiB limit.");
      this.pending = this.pending.length
        ? Buffer.concat([this.pending, part])
        : Buffer.from(part);
      if (newline < 0) break;
      let frame = this.pending;
      if (frame.at(-1) === 0x0d) frame = frame.subarray(0, -1);
      frames.push(frame);
      this.pending = Buffer.alloc(0);
      offset = newline + 1;
    }
    return frames;
  }

  finish(): Buffer | undefined {
    const frame = this.pending;
    this.pending = Buffer.alloc(0);
    return frame.length ? frame : undefined;
  }
}
