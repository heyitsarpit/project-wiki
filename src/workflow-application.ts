import { resolve } from "node:path";

import { Result, Schema } from "effect";

import { checkRepositoryWithDiscovery } from "./repository-check.js";

const RepositoryDiagnosticSchema = Schema.Struct({
  filePath: Schema.String,
  line: Schema.Number,
  code: Schema.String,
  message: Schema.String,
});

const WorkflowCheckRequestSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("check"),
  root: Schema.NonEmptyString,
  requestId: Schema.optionalKey(Schema.String),
});

/** Request variants are added here as their application routes are integrated. */
export const WorkflowRequestSchema = Schema.Union([WorkflowCheckRequestSchema]);
export type WorkflowRequest = typeof WorkflowRequestSchema.Type;

const CheckDataSchema = Schema.Struct({
  diagnostics: Schema.Array(RepositoryDiagnosticSchema),
});

const WorkflowCheckSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("check"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(true),
  data: CheckDataSchema,
});

const WorkflowCheckInvalidSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.Literal("check"),
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  data: CheckDataSchema,
});

const WorkflowErrorSchema = Schema.Struct({
  code: Schema.Literals([
    "INVALID_JSON",
    "INVALID_REQUEST",
    "UNSUPPORTED_VERSION",
    "UNSUPPORTED_OPERATION",
    "CHECK_FAILED",
  ]),
  message: Schema.String,
});

const WorkflowErrorResponseSchema = Schema.Struct({
  version: Schema.Literal(1),
  op: Schema.String,
  root: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  ok: Schema.Literal(false),
  error: WorkflowErrorSchema,
});

/** Result variants are added here as their application routes are integrated. */
export const WorkflowResultSchema = Schema.Union([
  WorkflowCheckSuccessSchema,
  WorkflowCheckInvalidSchema,
  WorkflowErrorResponseSchema,
]);
export type WorkflowResult = typeof WorkflowResultSchema.Type;

export interface WorkflowApplicationService {
  readonly execute: (request: WorkflowRequest) => Promise<WorkflowResult>;
}

function requestIdFields(requestId: string | undefined): {
  readonly requestId?: string;
} {
  return requestId === undefined ? {} : { requestId };
}

function checkedWorkflowResult(value: WorkflowResult): WorkflowResult {
  const encoded = Schema.encodeUnknownSync(WorkflowResultSchema)(value);
  return Schema.decodeUnknownSync(WorkflowResultSchema)(encoded);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Application behavior for the implemented workflow check operation. */
export const workflowApplicationService: WorkflowApplicationService = {
  async execute(request) {
    const root = resolve(request.root);
    const envelope = {
      version: 1 as const,
      op: "check" as const,
      root,
    };
    try {
      const checked = await checkRepositoryWithDiscovery(root);
      const data = { diagnostics: checked.result.diagnostics };
      return checkedWorkflowResult(
        checked.result.ok
          ? {
              ...envelope,
              ...requestIdFields(request.requestId),
              ok: true,
              data,
            }
          : {
              ...envelope,
              ...requestIdFields(request.requestId),
              ok: false,
              data,
            },
      );
    } catch (error) {
      return checkedWorkflowResult({
        ...envelope,
        ...requestIdFields(request.requestId),
        ok: false,
        error: {
          code: "CHECK_FAILED",
          message: errorMessage(error),
        },
      });
    }
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface RequestMetadata {
  readonly op: string;
  readonly root: string;
  readonly requestId?: string;
}

function requestMetadata(value: unknown): RequestMetadata {
  const record = isRecord(value) ? value : {};
  const root =
    typeof record.root === "string" ? resolve(record.root) : resolve();
  return {
    op: typeof record.op === "string" ? record.op : "check",
    root,
    ...(typeof record.requestId === "string"
      ? { requestId: record.requestId }
      : {}),
  };
}

function protocolFailure(
  code:
    | "INVALID_JSON"
    | "INVALID_REQUEST"
    | "UNSUPPORTED_VERSION"
    | "UNSUPPORTED_OPERATION",
  message: string,
  value?: unknown,
): WorkflowResult {
  const metadata = requestMetadata(value);
  return checkedWorkflowResult({
    version: 1,
    ...metadata,
    ok: false,
    error: { code, message },
  });
}

function protocolFailureExitCode(result: WorkflowResult): number {
  return "error" in result && result.error.code !== "CHECK_FAILED" ? 2 : 1;
}

export interface WorkflowJsonOutcome {
  readonly response: WorkflowResult;
  readonly exitCode: number;
}

/** Decode an explicit stdin JSON request, then pass admitted requests to the service. */
export async function runWorkflowJsonProtocol(
  input: string,
  service: WorkflowApplicationService = workflowApplicationService,
): Promise<WorkflowJsonOutcome> {
  let value: unknown;
  try {
    value = JSON.parse(input) as unknown;
  } catch {
    const response = protocolFailure(
      "INVALID_JSON",
      "Input must contain one JSON request.",
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  if (!isRecord(value) || typeof value.version !== "number") {
    const response = protocolFailure(
      "INVALID_REQUEST",
      "Request must include a numeric version.",
      value,
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  if (value.version !== 1) {
    const response = protocolFailure(
      "UNSUPPORTED_VERSION",
      `Protocol version ${value.version} is not supported.`,
      value,
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  if (typeof value.op !== "string") {
    const response = protocolFailure(
      "INVALID_REQUEST",
      "Request must include an operation name.",
      value,
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  if (value.op !== "check") {
    const response = protocolFailure(
      "UNSUPPORTED_OPERATION",
      `Operation ${value.op} is not available in this release stage.`,
      value,
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  const decoded = Schema.decodeUnknownResult(WorkflowRequestSchema)(value);
  if (Result.isFailure(decoded)) {
    const response = protocolFailure(
      "INVALID_REQUEST",
      "Request does not match the check operation schema.",
      value,
    );
    return { response, exitCode: protocolFailureExitCode(response) };
  }

  try {
    const response = checkedWorkflowResult(
      await service.execute(decoded.success),
    );
    return {
      response,
      exitCode: response.ok ? 0 : 1,
    };
  } catch (error) {
    const metadata = requestMetadata(decoded.success);
    const response = checkedWorkflowResult({
      version: 1,
      ...metadata,
      ok: false,
      error: { code: "CHECK_FAILED", message: errorMessage(error) },
    });
    return { response, exitCode: 1 };
  }
}

/** Encode through the result schema before writing a protocol response. */
export function encodeWorkflowResult(result: WorkflowResult): string {
  return JSON.stringify(Schema.encodeUnknownSync(WorkflowResultSchema)(result));
}

/** Encode and decode a result to apply the Effect Schema contract at a boundary. */
export function validateWorkflowResult(value: unknown): WorkflowResult {
  const encoded = Schema.encodeUnknownSync(WorkflowResultSchema)(value);
  return Schema.decodeUnknownSync(WorkflowResultSchema)(encoded);
}
