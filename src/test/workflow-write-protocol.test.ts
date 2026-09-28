import assert from "node:assert/strict";
import test from "node:test";

import { Result, Schema } from "effect";

import {
  runWorkflowJsonProtocol,
  WorkflowRequestSchema,
  WorkflowResultSchema,
  workflowApplicationService,
} from "../workflow-application.js";
import type { WorkflowApplicationService } from "../workflow-application.js";
import type {
  WorkflowEditResult,
  WorkflowLinkResult,
} from "../workflow-application.js";

const root = "/tmp/workflow-write-protocol-repository";

const validRequests = [
  {
    version: 1,
    op: "write.edit.plan",
    root,
    input: { planId: "Roadmap", fields: { title: "Updated roadmap" } },
  },
  {
    version: 1,
    op: "write.edit.epic",
    root,
    input: { epicId: "Demo", fields: { status: "active" } },
  },
  {
    version: 1,
    op: "write.edit.phase",
    root,
    input: { epicId: "Demo", phaseId: "P1", fields: { title: "First" } },
  },
  {
    version: 1,
    op: "write.edit.task",
    root,
    input: {
      epicId: "Demo",
      taskId: "T1",
      fields: { title: "Updated task", defer_until: "2026-10-01" },
    },
  },
  {
    version: 1,
    op: "write.edit.spec",
    root,
    input: {
      specId: "Design",
      fields: { status: "accepted", derives_from: ["@plan.Roadmap.D1"] },
    },
  },
  {
    version: 1,
    op: "write.link",
    root,
    input: {
      operation: "add",
      kind: "derives-from",
      source: { kind: "task", epicId: "Demo", taskId: "T1" },
      target: { kind: "plan", planId: "Roadmap", objectId: "D1" },
    },
  },
] as const;

test("write edit and link requests are admitted by the inferred schema union", () => {
  for (const request of validRequests) {
    const decoded = Schema.decodeUnknownResult(WorkflowRequestSchema)(request);
    assert.equal(
      Result.isSuccess(decoded),
      true,
      `${request.op} is admitted by the shared request schema`,
    );
  }
});

test("edit and link results are admitted by the inferred result union", () => {
  const editResult: WorkflowEditResult = {
    version: 1,
    op: "write.edit.task",
    root,
    ok: true,
    data: { preview: [], diagnostics: [], written: true },
  };
  const linkResult: WorkflowLinkResult = {
    version: 1,
    op: "write.link",
    root,
    requestId: "link-refused",
    ok: false,
    error: { code: "WRITE_REFUSED", message: "The link is not valid." },
  };

  for (const response of [editResult, linkResult]) {
    const decoded = Schema.decodeUnknownResult(WorkflowResultSchema)(response);
    assert.equal(Result.isSuccess(decoded), true);
  }
});

test("malformed edit and link requests preserve metadata and stop before dispatch", async () => {
  const invalid = [
    {
      version: 1,
      op: "write.edit.task",
      root,
      requestId: "invalid-edit",
      input: {
        epicId: "Demo",
        taskId: "T1",
        fields: { priority: 5 },
      },
    },
    {
      version: 1,
      op: "write.link",
      root,
      requestId: "invalid-link",
      input: {
        operation: "add",
        kind: "custom",
        source: { kind: "task", epicId: "Demo", taskId: "T1" },
        target: { kind: "plan", planId: "Roadmap", objectId: "D1" },
      },
    },
  ] as const;

  let calls = 0;
  const service: WorkflowApplicationService = {
    async execute(request) {
      calls += 1;
      return workflowApplicationService.execute(request);
    },
  };

  for (const request of invalid) {
    const outcome = await runWorkflowJsonProtocol(
      JSON.stringify(request),
      service,
    );
    assert.equal(outcome.exitCode, 2);
    assert.deepEqual(outcome.response, {
      version: 1,
      op: request.op,
      root,
      requestId: request.requestId,
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: `Request does not match the ${request.op} operation schema.`,
      },
    });
  }

  assert.equal(calls, 0);
});
