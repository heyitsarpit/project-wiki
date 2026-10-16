import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Result, Schema } from "effect";

import {
  createWorkflowApplicationService,
  runWorkflowJsonProtocol,
  WorkflowRequestSchema,
  workflowApplicationService,
} from "../workflow-application.js";
import type {
  WorkflowApplicationService,
  WorkflowRequest,
} from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";

async function captureArgv(
  args: readonly string[],
  applicationService: WorkflowApplicationService,
): Promise<{
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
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
  try {
    const status = await runWorkflowCli(args, { applicationService });
    return { status, stdout, stderr };
  } finally {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
  }
}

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
    input: { mode: "check", indentationWidth: 2 },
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
  const invalidIndentWidth = await runWorkflowJsonProtocol(
    JSON.stringify({
      ...request,
      requestId: "format-bad-indent-width",
      input: { mode: "check", indentationWidth: 3 },
    }),
    service,
  );
  assert.deepEqual(invalidIndentWidth, {
    exitCode: 2,
    response: {
      version: 1,
      op: "repair.format",
      root,
      requestId: "format-bad-indent-width",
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
    input: { mode: "check", indentationWidth: 2 },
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
      ["format", "--check", "--indent-width", "2", "--json", "--root", root],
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
      input: { mode: "check", indentationWidth: 2 },
    },
  ]);
  assert.deepEqual(JSON.parse(stdout), {
    ok: protocol.response.ok,
    command: "format",
    files: protocol.response.data.files,
    written: protocol.response.data.written,
  });
});

test("repair.index JSON and argv share one typed dry-run result", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-index-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  const requests: WorkflowRequest[] = [];
  const service: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(request: Request) {
      requests.push(request);
      return workflowApplicationService.execute(request);
    },
  };
  const protocolRequest = {
    version: 1,
    op: "repair.index",
    root,
    requestId: "index-one",
    input: { dryRun: true },
  } as const;
  assert.ok(
    Result.isSuccess(
      Schema.decodeUnknownResult(WorkflowRequestSchema)(protocolRequest),
    ),
  );
  const protocol = await runWorkflowJsonProtocol(
    JSON.stringify(protocolRequest),
    service,
  );
  assert.equal(protocol.exitCode, 0);
  assert.deepEqual(protocol.response, {
    version: 1,
    op: "repair.index",
    root,
    requestId: "index-one",
    ok: true,
    data: {
      paths: [],
      diagnostics: [],
      written: false,
      preview: [
        {
          path: "workflow/spec.index",
          action: "create",
          before: null,
          after: "",
        },
      ],
      cleanupWarnings: [],
    },
  });

  const argv = await captureArgv(
    ["index", "--dry-run", "--json", "--root", root],
    service,
  );
  assert.equal(argv.status, 0);
  assert.equal(argv.stderr, "");
  assert.deepEqual(requests, [
    protocolRequest,
    {
      version: 1,
      op: "repair.index",
      root,
      input: { dryRun: true },
    },
  ]);
  assert.deepEqual(JSON.parse(argv.stdout), {
    ok: true,
    command: "index",
    paths: [],
    written: false,
    preview: [
      {
        path: "workflow/spec.index",
        action: "create",
        before: null,
        after: "",
      },
    ],
  });
  await assert.rejects(readFile(join(root, "workflow/spec.index")), {
    code: "ENOENT",
  });

  const malformed = await runWorkflowJsonProtocol(
    JSON.stringify({
      ...protocolRequest,
      requestId: "index-invalid",
      input: { dryRun: "yes" },
    }),
    service,
  );
  assert.deepEqual(malformed, {
    exitCode: 2,
    response: {
      version: 1,
      op: "repair.index",
      root,
      requestId: "index-invalid",
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: "Request does not match the repair.index operation schema.",
      },
    },
  });
  assert.equal(requests.length, 2);
  await assert.rejects(readFile(join(root, "workflow/spec.index")), {
    code: "ENOENT",
  });
});

test("repair.index JSON service failures retain root and requestId", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-index-failure-protocol-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));

  const service = createWorkflowApplicationService({
    repairIndexSnapshot: async () => {
      throw new Error("injected repair snapshot failure");
    },
  });
  const outcome = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "repair.index",
      root,
      requestId: "index-failure-one",
      input: { dryRun: true },
    }),
    service,
  );

  assert.deepEqual(outcome, {
    exitCode: 1,
    response: {
      version: 1,
      op: "repair.index",
      root,
      requestId: "index-failure-one",
      ok: false,
      error: {
        code: "REPAIR_FAILED",
        message: "injected repair snapshot failure",
      },
    },
  });
});

test("repair.cleanup JSON and argv share one typed dry-run result", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-cleanup-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "workflow/spec.index"), "");

  const requests: WorkflowRequest[] = [];
  const service: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(request: Request) {
      requests.push(request);
      return workflowApplicationService.execute(request);
    },
  };
  const protocolRequest = {
    version: 1,
    op: "repair.cleanup",
    root,
    requestId: "cleanup-one",
    input: { dryRun: true },
  } as const;
  assert.ok(
    Result.isSuccess(
      Schema.decodeUnknownResult(WorkflowRequestSchema)(protocolRequest),
    ),
  );
  const protocol = await runWorkflowJsonProtocol(
    JSON.stringify(protocolRequest),
    service,
  );
  assert.deepEqual(protocol, {
    exitCode: 0,
    response: {
      version: 1,
      op: "repair.cleanup",
      root,
      requestId: "cleanup-one",
      ok: true,
      data: {
        preview: [],
        diagnostics: [],
        written: false,
        removedTaskCount: 0,
      },
    },
  });

  const argv = await captureArgv(
    ["cleanup", "--dry-run", "--json", "--root", root],
    service,
  );
  assert.equal(argv.status, 0);
  assert.equal(argv.stderr, "");
  assert.deepEqual(requests, [
    protocolRequest,
    {
      version: 1,
      op: "repair.cleanup",
      root,
      input: { dryRun: true },
    },
  ]);
  assert.deepEqual(JSON.parse(argv.stdout), {
    ok: true,
    command: "cleanup",
    root,
    preview: [],
    diagnostics: [],
    written: false,
  });

  const malformed = await runWorkflowJsonProtocol(
    JSON.stringify({
      ...protocolRequest,
      requestId: "cleanup-invalid",
      input: { dryRun: "yes" },
    }),
    service,
  );
  assert.deepEqual(malformed, {
    exitCode: 2,
    response: {
      version: 1,
      op: "repair.cleanup",
      root,
      requestId: "cleanup-invalid",
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message: "Request does not match the repair.cleanup operation schema.",
      },
    },
  });
  assert.equal(requests.length, 2);
  assert.equal(await readFile(join(root, "workflow/spec.index"), "utf8"), "");
});

test("repair.migrate.spec-refs JSON and argv share one typed dry-run result", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-migrate-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "workflow/spec.index"), "");

  const requests: WorkflowRequest[] = [];
  const service: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(request: Request) {
      requests.push(request);
      return workflowApplicationService.execute(request);
    },
  };
  const protocolRequest = {
    version: 1,
    op: "repair.migrate.spec-refs",
    root,
    requestId: "migration-one",
    input: { dryRun: true },
  } as const;
  assert.ok(
    Result.isSuccess(
      Schema.decodeUnknownResult(WorkflowRequestSchema)(protocolRequest),
    ),
  );
  const protocol = await runWorkflowJsonProtocol(
    JSON.stringify(protocolRequest),
    service,
  );
  assert.deepEqual(protocol, {
    exitCode: 0,
    response: {
      version: 1,
      op: "repair.migrate.spec-refs",
      root,
      requestId: "migration-one",
      ok: true,
      data: {
        preview: [],
        diagnostics: [],
        written: false,
        cleanupWarnings: [],
      },
    },
  });

  const argv = await captureArgv(
    ["migrate", "spec-refs", "--dry-run", "--json", "--root", root],
    service,
  );
  assert.equal(argv.status, 0);
  assert.equal(argv.stderr, "");
  assert.deepEqual(requests, [
    protocolRequest,
    {
      version: 1,
      op: "repair.migrate.spec-refs",
      root,
      input: { dryRun: true },
    },
  ]);
  assert.deepEqual(JSON.parse(argv.stdout), {
    ok: true,
    command: "migrate spec-refs",
    root,
    preview: [],
    diagnostics: [],
    written: false,
    cleanupWarnings: [],
  });

  const malformed = await runWorkflowJsonProtocol(
    JSON.stringify({
      ...protocolRequest,
      requestId: "migration-invalid",
      input: { dryRun: "yes" },
    }),
    service,
  );
  assert.deepEqual(malformed, {
    exitCode: 2,
    response: {
      version: 1,
      op: "repair.migrate.spec-refs",
      root,
      requestId: "migration-invalid",
      ok: false,
      error: {
        code: "INVALID_REQUEST",
        message:
          "Request does not match the repair.migrate.spec-refs operation schema.",
      },
    },
  });
  assert.equal(requests.length, 2);
  assert.equal(await readFile(join(root, "workflow/spec.index"), "utf8"), "");
});
