import { resolve } from "node:path";

import {
  validateWorkflowResult,
  type WorkflowApplicationService,
  type WorkflowRequest,
  type WorkflowResultForRequest,
} from "./workflow-application.js";
import { daemonIsCurrent, ownDaemonSource } from "./specd-build.js";
import { SpecdClient } from "./specd-client.js";

function closeQuietly(client: SpecdClient): void {
  void client.close().catch(() => undefined);
}

/**
 * Prefer a reconciled daemon for single queries; batches keep one-shot
 * semantics, and `check` always runs one-shot because the daemon's incremental
 * validation does not resolve links or report warnings.
 *
 * Gotchas: only a daemon running this build's own module, not rebuilt since it
 * started, answers; any other daemon is ignored and the query runs in-process.
 * `WK_NO_SPECD=1` skips daemons altogether.
 */
export function createSpecdWorkflowApplicationService(
  fallback: WorkflowApplicationService,
): WorkflowApplicationService {
  const own = ownDaemonSource(import.meta.url);
  return {
    async execute<Request extends WorkflowRequest>(
      request: Request,
    ): Promise<WorkflowResultForRequest<Request>> {
      if (
        request.op !== "query.list" &&
        request.op !== "query.show" &&
        request.op !== "query.next" &&
        request.op !== "query.references"
      )
        return fallback.execute(request);

      if (process.env["WK_NO_SPECD"]) return fallback.execute(request);

      let client: SpecdClient | undefined;
      try {
        client = await SpecdClient.connect(request.root, {
          connectTimeoutMs: 100,
          requestTimeoutMs: 300,
          reconnectAttempts: 1,
        });
        if (!daemonIsCurrent((await client.health()).source, own))
          throw new Error("specd runs another build.");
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
      } catch {
        if (client) closeQuietly(client);
      }

      return fallback.execute(request);
    },
  };
}
