import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Result, Schema } from "effect";

import {
  runWorkflowJsonProtocol,
  WorkflowRequestSchema,
  workflowApplicationService,
} from "../workflow-application.js";
import type {
  WorkflowApplicationService,
  WorkflowRequest,
} from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";

test("repair.format JSON is schema-admitted before shared service execution", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-repair-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "docs"));
  await writeFile(join(root, "docs/keep.txt"), "leave this file alone\n");
  const before = await readFile(join(root, "docs/keep.txt"), "utf8");

  const request = {
    version: 1,
    op: "repair.format",
    root,
    requestId: "format-one",
    input: { mode: "check" },
  };
  assert.ok(
    Result.isSuccess(
      Schema.decodeUnknownResult(WorkflowRequestSchema)(request),
    ),
  );

  const calls: unknown[] = [];
  const service: WorkflowApplicationService = {
    async execute(admitted) {
      calls.push(admitted);
      return workflowApplicationService.execute(admitted);
    },
  };
  const success = await runWorkflowJsonProtocol(
    JSON.stringify(request),
    service,
  );
  assert.deepEqual(success, {
    exitCode: 0,
    response: {
      version: 1,
      op: "repair.format",
      root,
      requestId: "format-one",
      ok: true,
      data: { files: [], written: false, cleanupWarnings: [] },
    },
  });

  const malformed = await runWorkflowJsonProtocol(
    JSON.stringify({
      ...request,
      requestId: "format-bad-mode",
      input: { mode: "preview" },
    }),
    service,
  );
  assert.deepEqual(malformed, {
    exitCode: 2,
    response: {
      version: 1,
      op: "repair.format",
      root,
      requestId: "format-bad-mode",
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: "Request does not match the repair.format operation schema.",
      },
    },
  });
  assert.equal(
    calls.length,
    1,
    "invalid operation input never reaches service",
  );
  assert.equal(await readFile(join(root, "docs/keep.txt"), "utf8"), before);
});

test("repair.format argv invokes the same typed service request as stdin JSON", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-repair-adapter-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "keep.txt"), "keep unchanged\n");

  const requests: WorkflowRequest[] = [];
  const service: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(request: Request) {
      requests.push(request);
      return workflowApplicationService.execute(request);
    },
  };
  const protocolRequest = {
    version: 1,
    op: "repair.format",
    root,
    requestId: "adapter-one",
    input: { mode: "check" },
  } as const;
  const protocol = await runWorkflowJsonProtocol(
    JSON.stringify(protocolRequest),
    service,
  );

  let stdout = "";
  let stderr = "";
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr +=
      typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  }) as typeof process.stderr.write;
  let status: number;
  try {
    status = await runWorkflowCli(
      ["repair", "format", "--check", "--json", "--root", root],
      { applicationService: service },
    );
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }

  assert.equal(protocol.exitCode, 0);
  assert.equal(protocol.response.op, "repair.format");
  assert.ok("data" in protocol.response);
  assert.equal(status, 0);
  assert.equal(stderr, "");
  assert.deepEqual(requests, [
    protocolRequest,
    {
      version: 1,
      op: "repair.format",
      root,
      input: { mode: "check" },
    },
  ]);
  assert.deepEqual(JSON.parse(stdout), {
    ok: protocol.response.ok,
    command: "repair format",
    files: protocol.response.data.files,
    written: protocol.response.data.written,
  });
});
