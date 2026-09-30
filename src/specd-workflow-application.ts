import { resolve } from "node:path";

import {
  validateWorkflowResult,
  type WorkflowApplicationService,
  type WorkflowRequest,
  type WorkflowResult,
  type WorkflowResultForRequest,
} from "./workflow-application.js";
import { SPEC_D_PROTOCOL_VERSION } from "./specd-protocol.js";
import { SpecdClient } from "./specd-client.js";

type CheckRequest = Extract<WorkflowRequest, { readonly op: "check" }>;
type CheckResult = Extract<WorkflowResult, { readonly op: "check" }>;

function checkResultForRequest<Request extends CheckRequest>(
  request: Request,
  value: unknown,
): WorkflowResultForRequest<Request> {
  const result = validateWorkflowResult(value);
  if (result.op !== request.op)
    throw new Error("specd check result does not match its request.");
  return result as WorkflowResultForRequest<Request>;
}

function closeQuietly(client: SpecdClient): void {
  void client.close().catch(() => undefined);
}

/** Prefer a reconciled daemon for checks and single queries; batches retain one-shot semantics. */
export function createSpecdWorkflowApplicationService(
  fallback: WorkflowApplicationService,
): WorkflowApplicationService {
  return {
    async execute<Request extends WorkflowRequest>(
      request: Request,
    ): Promise<WorkflowResultForRequest<Request>> {
      const isQuery =
        request.op === "query.list" ||
        request.op === "query.show" ||
        request.op === "query.next" ||
        request.op === "query.references";
      if (request.op !== "check" && !isQuery) return fallback.execute(request);

      let client: SpecdClient | undefined;
      try {
        client = await SpecdClient.connect(request.root, {
          connectTimeoutMs: 100,
          requestTimeoutMs: 300,
          reconnectAttempts: 1,
        });
        if (
          request.op === "query.list" ||
          request.op === "query.show" ||
          request.op === "query.next" ||
          request.op === "query.references"
        ) {
          const result = validateWorkflowResult(
            await client.query({ ...request, root: client.root }),
          );
          if (
            result.op !== request.op ||
            result.root !== client.root ||
            result.requestId !== request.requestId
          )
            throw new Error("specd query result does not match its request.");
          closeQuietly(client);
          return {
            ...result,
            root: resolve(request.root),
          } as WorkflowResultForRequest<Request>;
        }
        const health = await client.health();
        if (
          health.ready !== true ||
          health.protocolVersion !== SPEC_D_PROTOCOL_VERSION ||
          health.root !== client.root ||
          health.watching !== true
        ) {
          throw new Error("specd is not a fresh, compatible check service.");
        }

        const daemonCheck = await client.check();
        if (
          typeof daemonCheck.ok !== "boolean" ||
          !Array.isArray(daemonCheck.diagnostics) ||
          daemonCheck.ok !== (daemonCheck.diagnostics.length === 0)
        ) {
          throw new Error("specd returned an invalid check result.");
        }

        const result: CheckResult = checkResultForRequest(request, {
          version: 1,
          op: "check",
          root: resolve(request.root),
          ...(request.requestId === undefined
            ? {}
            : { requestId: request.requestId }),
          ok: daemonCheck.ok,
          data: { diagnostics: daemonCheck.diagnostics },
        });
        closeQuietly(client);
        return result as WorkflowResultForRequest<Request>;
      } catch {
        if (client) closeQuietly(client);
      }

      return fallback.execute(request);
    },
  };
}
