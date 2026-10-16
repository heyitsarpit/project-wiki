import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { Result, Schema } from "effect";

import {
  encodeWorkflowResult,
  runWorkflowJsonProtocol,
  WorkflowRequestSchema,
  WorkflowResultSchema,
  workflowApplicationService,
} from "../workflow-application.js";
import type {
  WorkflowApplicationService,
  WorkflowRequest,
  WorkflowResult,
  WorkflowResultForRequest,
} from "../workflow-application.js";

async function emptyRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-application-"));
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  return root;
}

test("Effect schemas admit the versioned check request and reject invalid versions", () => {
  const request = Schema.decodeUnknownSync(WorkflowRequestSchema)({
    version: 1,
    op: "check",
    root: "/repo",
    requestId: "request-17",
  });
  assert.deepEqual(request, {
    version: 1,
    op: "check",
    root: "/repo",
    requestId: "request-17",
  });

  const invalid = Schema.decodeUnknownResult(WorkflowRequestSchema)({
    version: 2,
    op: "check",
    root: "/repo",
  });
  assert.ok(Result.isFailure(invalid));
});

test("the application service checks one repository and returns diagnostic data", async (t) => {
  const root = await emptyRepository();
  t.after(async () => rm(root, { recursive: true, force: true }));

  const valid = await workflowApplicationService.execute({
    version: 1,
    op: "check",
    root,
    requestId: "valid-check",
  });
  assert.deepEqual(valid, {
    version: 1,
    op: "check",
    root,
    requestId: "valid-check",
    ok: true,
    data: { diagnostics: [] },
  });

  await mkdir(join(root, "specs"));
  await writeFile(
    join(root, "specs", "Example.spec"),
    "spec Example\n",
    "utf8",
  );
  const invalid = await workflowApplicationService.execute({
    version: 1,
    op: "check",
    root,
    requestId: "invalid-check",
  });
  assert.equal(invalid.ok, false);
  assert.ok("data" in invalid);
  if ("data" in invalid) {
    assert.ok(
      invalid.data.diagnostics.some(({ code }) => code === "SPEC_INDEX_STALE"),
    );
  }
  assert.equal(invalid.requestId, "invalid-check");
});

test("data export and import are versioned application operations", async (t) => {
  const root = await emptyRepository();
  t.after(async () => rm(root, { recursive: true, force: true }));

  const exported = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "data.export",
      root,
      requestId: "export-data",
    }),
  );
  assert.equal(exported.exitCode, 0);
  assert.deepEqual(exported.response, {
    version: 1,
    op: "data.export",
    root,
    requestId: "export-data",
    ok: true,
    data: {
      format: "code-spec-workflow-data",
      version: 1,
      files: [],
    },
  });

  const imported = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "data.import",
      root,
      requestId: "import-data",
      input: {
        dryRun: false,
        envelope: {
          format: "code-spec-workflow-data",
          version: 1,
          files: [
            {
              path: "specs/Imported.spec",
              content: [
                "spec Imported",
                "status proposed",
                "basis imported from portability",
                "location design/imported.spec",
                "",
              ].join("\n"),
            },
          ],
        },
      },
    }),
  );
  assert.equal(imported.exitCode, 0);
  assert.deepEqual(imported.response as unknown, {
    version: 1,
    op: "data.import",
    root,
    requestId: "import-data",
    ok: true,
    data: {
      diagnostics: [],
      preview: [
        {
          path: "workflow/spec.index",
          action: "update",
          before: "",
          after: "specs/Imported.spec\n",
        },
        {
          path: "specs/Imported.spec",
          action: "create",
          before: null,
          after: [
            "spec Imported",
            "status proposed",
            "basis imported from portability",
            "location design/imported.spec",
            "",
          ].join("\n"),
        },
      ].sort((a, b) => a.path.localeCompare(b.path)),
      written: true,
      cleanupWarnings: [],
    },
  });
  assert.deepEqual(
    Schema.decodeUnknownSync(WorkflowResultSchema)(
      JSON.parse(encodeWorkflowResult(imported.response)) as unknown,
    ),
    imported.response,
  );
});

test("data protocol failures preserve root and requestId", async () => {
  const missingRoot = join(tmpdir(), "workflow-data-root-that-is-missing");
  const failed = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "data.export",
      root: missingRoot,
      requestId: "failed-export",
    }),
  );
  assert.equal(failed.exitCode, 1);
  assert.equal(failed.response.root, missingRoot);
  assert.equal(failed.response.requestId, "failed-export");
  assert.ok("error" in failed.response);
  if ("error" in failed.response) {
    assert.equal(failed.response.error.code, "DATA_FAILED");
  }

  let invocations = 0;
  const service: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(
      request: Request,
    ): Promise<WorkflowResultForRequest<Request>> {
      invocations += 1;
      return workflowApplicationService.execute(request);
    },
  };
  const invalid = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "data.import",
      root: missingRoot,
      requestId: "invalid-import",
      input: {
        envelope: {
          format: "code-spec-workflow-data",
          version: 1,
          files: [{ path: 7, content: "invalid" }],
        },
      },
    }),
    service,
  );
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.response.root, missingRoot);
  assert.equal(invalid.response.requestId, "invalid-import");
  assert.ok("error" in invalid.response);
  if ("error" in invalid.response) {
    assert.equal(invalid.response.error.code, "INVALID_REQUEST");
  }
  assert.equal(invocations, 0);
});

test("handled check failures preserve the resolved root and requestId", async () => {
  const missingRoot = join(
    tmpdir(),
    "workflow-application-root-that-is-missing",
  );
  const outcome = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "check",
      root: missingRoot,
      requestId: "failed-check",
    }),
  );

  assert.equal(outcome.exitCode, 1);
  assert.deepEqual(outcome.response, {
    version: 1,
    op: "check",
    root: missingRoot,
    requestId: "failed-check",
    ok: false,
    error: {
      code: "CHECK_FAILED",
      message: `Repository root does not exist: ${missingRoot}`,
    },
  });
});

test("invalid requests and unsupported versions fail before service invocation", async (t) => {
  const root = await emptyRepository();
  t.after(async () => rm(root, { recursive: true, force: true }));
  let invocations = 0;
  const service: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(
      request: Request,
    ): Promise<WorkflowResultForRequest<Request>> {
      invocations += 1;
      return workflowApplicationService.execute(request);
    },
  };

  const unsupported = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 4,
      op: "check",
      root,
      requestId: "version-four",
    }),
    service,
  );
  assert.equal(unsupported.exitCode, 2);
  assert.deepEqual(unsupported.response, {
    version: 1,
    op: "check",
    root,
    requestId: "version-four",
    ok: false,
    error: {
      code: "UNSUPPORTED_VERSION",
      message: "Protocol version 4 is not supported.",
    },
  });

  const invalid = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "check",
      root: "",
      requestId: "bad-root",
    }),
    service,
  );
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.response.root, resolve(""));
  assert.equal(invalid.response.requestId, "bad-root");
  assert.equal(invocations, 0);
});

test("the result envelope encodes and decodes through Effect Schema", async (t) => {
  const root = await emptyRepository();
  t.after(async () => rm(root, { recursive: true, force: true }));
  const result = await workflowApplicationService.execute({
    version: 1,
    op: "check",
    root,
  });

  const encoded = encodeWorkflowResult(result);
  const decoded = Schema.decodeUnknownSync(WorkflowResultSchema)(
    JSON.parse(encoded) as unknown,
  );
  assert.deepEqual(decoded, result);

  const invalid = {
    version: 1,
    op: "check",
    root,
    ok: true,
    data: {
      diagnostics: [
        {
          filePath: "workflow/spec.index",
          line: "1",
          code: "X",
          message: "bad",
        },
      ],
    },
  };
  assert.ok(
    Result.isFailure(Schema.decodeUnknownResult(WorkflowResultSchema)(invalid)),
  );
  assert.throws(() =>
    encodeWorkflowResult(invalid as unknown as WorkflowResult),
  );
});
