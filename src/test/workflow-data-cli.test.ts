import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  runWorkflowJsonProtocol,
  workflowApplicationService,
} from "../workflow-application.js";
import type {
  WorkflowApplicationService,
  WorkflowRequest,
  WorkflowResultForRequest,
} from "../workflow-application.js";
import { importWorkflowData } from "../workflow-data.js";
import { runWorkflowCli } from "../workflow-cli.js";
import { cmd } from "../workflow-cli/program.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

const importedContent = [
  "spec Imported",
  "status proposed",
  "basis imported from portability",
  "location design/imported.spec",
  "",
].join("\n");

const otherContent = [
  "spec Other",
  "status proposed",
  "basis another artifact",
  "location design/other.spec",
  "",
].join("\n");

function runCli(cwd: string, args: readonly string[], input?: string) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    ...(input === undefined ? {} : { input }),
    env: { ...process.env, XDG_STATE_HOME: join(cwd, "state") },
  });
}

test("data argv import dry-run leaves multiple missing ancestors absent", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-data-cli-ancestors-"));
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  await mkdir(root);
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const nestedPath = "specs/Parent/Child/Imported.spec";
  const envelope = {
    format: "code-spec-workflow-data",
    version: 1,
    files: [{ path: nestedPath, content: importedContent }],
  };

  const dryRun = runCli(
    sandbox,
    ["import", "--dry-run", "--json", "--root", root],
    JSON.stringify(envelope),
  );
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.equal(dryRun.stderr, "");
  assert.deepEqual(JSON.parse(dryRun.stdout) as unknown, {
    ok: true,
    command: "import",
    root,
    diagnostics: [],
    preview: [
      {
        path: "workflow/spec.index",
        action: "update",
        before: "",
        after: `${nestedPath}\n`,
      },
      {
        path: nestedPath,
        action: "create",
        before: null,
        after: importedContent,
      },
    ].sort((a, b) => a.path.localeCompare(b.path)),
    written: false,
    cleanupWarnings: [],
  });

  assert.deepEqual(await readdir(root), ["workflow"]);
  assert.equal(await readFile(join(root, "workflow/spec.index"), "utf8"), "");
  await assert.rejects(readFile(join(root, nestedPath), "utf8"), {
    code: "ENOENT",
  });
});

test("data argv import rejects malformed file entries before execution", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-data-cli-malformed-"));
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  await mkdir(root);
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");

  const result = runCli(
    sandbox,
    ["import", "--root", root],
    JSON.stringify({
      format: "code-spec-workflow-data",
      version: 1,
      files: [{ path: "specs/Imported.spec" }],
    }),
  );

  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(
    result.stderr,
    "Expected a version 1 code-spec workflow data envelope.\n",
  );
  assert.deepEqual(await readdir(root), ["workflow"]);
  assert.equal(await readFile(join(root, "workflow/spec.index"), "utf8"), "");
});

test("data argv import uses the shared service, supports dry-run, and exports without workflow/spec.index", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-data-cli-"));
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  await mkdir(root);
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const envelope = {
    format: "code-spec-workflow-data",
    version: 1,
    files: [{ path: "specs/Imported.spec", content: importedContent }],
  };

  const dryRun = runCli(
    sandbox,
    ["import", "--dry-run", "--json", "--root", root],
    JSON.stringify(envelope),
  );
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.equal(dryRun.stderr, "");
  const dryRunResult = JSON.parse(dryRun.stdout) as {
    readonly ok: boolean;
    readonly root: string;
    readonly written: boolean;
    readonly preview: readonly { readonly path: string }[];
  };
  assert.equal(dryRunResult.ok, true);
  assert.equal(dryRunResult.root, root);
  assert.equal(dryRunResult.written, false);
  assert.deepEqual(
    dryRunResult.preview.map(({ path }) => path),
    ["specs/Imported.spec", "workflow/spec.index"],
  );
  assert.equal(await readFile(join(root, "workflow/spec.index"), "utf8"), "");
  await assert.rejects(readFile(join(root, "specs/Imported.spec"), "utf8"), {
    code: "ENOENT",
  });

  const imported = runCli(
    sandbox,
    ["import", "--json", "--root", root],
    JSON.stringify(envelope),
  );
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stderr, "");
  const importedResult = JSON.parse(imported.stdout) as {
    readonly ok: boolean;
    readonly command: string;
    readonly root: string;
    readonly diagnostics: readonly unknown[];
    readonly preview: readonly unknown[];
    readonly written: boolean;
    readonly cleanupWarnings: readonly unknown[];
  };
  assert.deepEqual(importedResult, {
    ok: true,
    command: "import",
    root,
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
        after: importedContent,
      },
    ].sort((a, b) => a.path.localeCompare(b.path)),
    written: true,
    cleanupWarnings: [],
  });

  await writeFile(join(root, "specs/Other.spec"), otherContent, "utf8");
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/Imported.spec\nspecs/Other.spec\n",
    "utf8",
  );

  const protocolRoot = join(sandbox, "protocol-repo");
  await mkdir(protocolRoot);
  await writeFile(join(protocolRoot, "workflow/spec.index"), "", "utf8");
  const protocol = await runWorkflowJsonProtocol(
    JSON.stringify({
      version: 1,
      op: "data.import",
      root: protocolRoot,
      requestId: "protocol-import",
      input: { envelope, dryRun: false },
    }),
  );
  assert.equal(protocol.exitCode, 0);
  assert.equal(protocol.response.op, "data.import");
  if (protocol.response.op === "data.import" && "data" in protocol.response) {
    assert.equal(protocol.response.requestId, "protocol-import");
    assert.deepEqual(protocol.response.data, {
      diagnostics: importedResult.diagnostics,
      preview: importedResult.preview,
      written: importedResult.written,
      cleanupWarnings: importedResult.cleanupWarnings,
    });
  }
  assert.equal(
    await readFile(join(protocolRoot, "workflow/spec.index"), "utf8"),
    "specs/Imported.spec\n",
  );

  const noOp = runCli(
    sandbox,
    ["import", "--json", "--root", root],
    JSON.stringify(envelope),
  );
  assert.equal(noOp.status, 0, noOp.stderr);
  assert.deepEqual(JSON.parse(noOp.stdout) as unknown, {
    ok: true,
    command: "import",
    root,
    diagnostics: [],
    preview: [],
    written: false,
    cleanupWarnings: [],
  });

  const conflict = runCli(
    sandbox,
    ["import", "--json", "--root", root],
    JSON.stringify({
      ...envelope,
      files: [
        {
          path: "specs/Imported.spec",
          content: importedContent.replace("basis imported", "basis conflict"),
        },
      ],
    }),
  );
  assert.equal(conflict.status, 1);
  assert.equal(conflict.stderr, "");
  const conflictResult = JSON.parse(conflict.stdout) as {
    readonly ok: boolean;
    readonly diagnostics: readonly { readonly code: string }[];
  };
  assert.equal(conflictResult.ok, false);
  assert.equal(conflictResult.diagnostics[0]?.code, "DATA_PATH_CONFLICT");
  assert.equal(
    await readFile(join(root, "specs/Imported.spec"), "utf8"),
    importedContent,
  );

  const exported = runCli(sandbox, ["export", "--root", root]);
  assert.equal(exported.status, 0, exported.stderr);
  assert.equal(exported.stderr, "");
  assert.deepEqual(JSON.parse(exported.stdout) as unknown, {
    ...envelope,
    files: [
      { path: "specs/Imported.spec", content: importedContent },
      { path: "specs/Other.spec", content: otherContent },
    ],
  });

  const outputPath = join(sandbox, "portable.json");
  const exportedToFile = runCli(sandbox, [
    "export",
    "--root",
    root,
    "--output",
    outputPath,
  ]);
  assert.equal(exportedToFile.status, 0, exportedToFile.stderr);
  assert.equal(exportedToFile.stderr, "");
  assert.deepEqual(
    JSON.parse(await readFile(outputPath, "utf8")) as unknown,
    JSON.parse(exported.stdout) as unknown,
  );

  const invalidUsage = runCli(sandbox, [
    "import",
    "extra-argument",
    "--root",
    root,
  ]);
  assert.equal(invalidUsage.status, 2);
  assert.equal(invalidUsage.stdout, "");
  assert.match(
    invalidUsage.stderr,
    /Unexpected positional argument: "extra-argument"/,
  );
  assert.ok(invalidUsage.stderr.includes(`USAGE\n  ${cmd("import")}`));
});

test("top-level workflow --json stdin dispatch routes export and import", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-data-protocol-cli-"));
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const sourceRoot = join(sandbox, "source");
  const targetRoot = join(sandbox, "target");
  await mkdir(join(sourceRoot, "specs"), { recursive: true });
  await mkdir(targetRoot);
  await writeFile(join(sourceRoot, "specs/Imported.spec"), importedContent);
  await writeFile(join(sourceRoot, "specs/Other.spec"), otherContent);
  await writeFile(
    join(sourceRoot, "workflow/spec.index"),
    "specs/Imported.spec\nspecs/Other.spec\n",
  );
  await writeFile(join(targetRoot, "workflow/spec.index"), "");

  const exportRequest = {
    version: 1,
    op: "data.export",
    root: sourceRoot,
    requestId: "top-level-export",
  };
  const exported = runCli(sandbox, ["--json"], JSON.stringify(exportRequest));
  assert.equal(exported.status, 0, exported.stderr);
  assert.equal(exported.stderr, "");
  const exportResponse = JSON.parse(exported.stdout) as {
    readonly version: number;
    readonly op: string;
    readonly root: string;
    readonly requestId: string;
    readonly ok: boolean;
    readonly data: unknown;
  };
  assert.deepEqual(exportResponse, {
    version: 1,
    op: "data.export",
    root: sourceRoot,
    requestId: "top-level-export",
    ok: true,
    data: {
      format: "code-spec-workflow-data",
      version: 1,
      files: [
        { path: "specs/Imported.spec", content: importedContent },
        { path: "specs/Other.spec", content: otherContent },
      ],
    },
  });

  const importRequest = {
    version: 1,
    op: "data.import",
    root: targetRoot,
    requestId: "top-level-import",
    input: { envelope: exportResponse.data, dryRun: false },
  };
  const imported = runCli(sandbox, ["--json"], JSON.stringify(importRequest));
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stderr, "");
  const importResponse = JSON.parse(imported.stdout) as {
    readonly version: number;
    readonly op: string;
    readonly root: string;
    readonly requestId: string;
    readonly ok: boolean;
    readonly data: {
      readonly diagnostics: readonly unknown[];
      readonly preview: readonly unknown[];
      readonly written: boolean;
      readonly cleanupWarnings: readonly unknown[];
    };
  };
  assert.equal(importResponse.version, 1);
  assert.equal(importResponse.op, "data.import");
  assert.equal(importResponse.root, targetRoot);
  assert.equal(importResponse.requestId, "top-level-import");
  assert.equal(importResponse.ok, true);
  assert.deepEqual(importResponse.data.diagnostics, []);
  assert.equal(importResponse.data.written, true);
  assert.equal(importResponse.data.preview.length, 3);
  assert.deepEqual(importResponse.data.cleanupWarnings, []);
  assert.equal(
    await readFile(join(targetRoot, "workflow/spec.index"), "utf8"),
    "specs/Imported.spec\nspecs/Other.spec\n",
  );
  assert.equal(
    await readFile(join(targetRoot, "specs/Imported.spec"), "utf8"),
    importedContent,
  );
  assert.equal(
    await readFile(join(targetRoot, "specs/Other.spec"), "utf8"),
    otherContent,
  );
});

test("top-level workflow --json import reports transaction failure after rollback", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-data-cli-rollback-"));
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  const stateHome = join(sandbox, "state");
  const existingContent = [
    "spec Existing",
    "status proposed",
    "basis existing artifact",
    "location design/existing.spec",
    "",
  ].join("\n");
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(join(root, "specs/existing.spec"), existingContent);
  await writeFile(join(root, "workflow/spec.index"), "specs/existing.spec\n");

  let linkCalls = 0;
  const faultingService: WorkflowApplicationService = {
    async execute<Request extends WorkflowRequest>(
      request: Request,
    ): Promise<WorkflowResultForRequest<Request>> {
      if (request.op === "data.import") {
        await importWorkflowData(request.root, request.input.envelope, {
          dryRun: request.input.dryRun ?? false,
          transactionOptions: {
            linkFile: async (from, to) => {
              linkCalls += 1;
              if (linkCalls === 2) {
                throw new Error("injected data install failure");
              }
              await link(from, to);
            },
          },
        });
      }
      return workflowApplicationService.execute(request);
    },
  };

  const request = JSON.stringify({
    version: 1,
    op: "data.import",
    root,
    requestId: "rollback-import",
    input: {
      envelope: {
        format: "code-spec-workflow-data",
        version: 1,
        files: [{ path: "specs/Imported.spec", content: importedContent }],
      },
    },
  });
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process, "stdin");
  assert.ok(stdinDescriptor?.configurable);
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  Object.defineProperty(process, "stdin", {
    configurable: true,
    enumerable: true,
    value: Readable.from([request]),
  });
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
    status = await runWorkflowCli(["--json"], {
      applicationService: faultingService,
    });
  } finally {
    Object.defineProperty(process, "stdin", stdinDescriptor);
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
  }

  assert.equal(status, 1);
  assert.equal(stderr, "");
  assert.deepEqual(JSON.parse(stdout) as unknown, {
    version: 1,
    op: "data.import",
    root,
    requestId: "rollback-import",
    ok: false,
    error: {
      code: "DATA_FAILED",
      message: "injected data install failure",
    },
  });
  assert.equal(linkCalls, 3);
  assert.equal(
    await readFile(join(root, "workflow/spec.index"), "utf8"),
    "specs/existing.spec\n",
  );
  assert.equal(
    await readFile(join(root, "specs/existing.spec"), "utf8"),
    existingContent,
  );
  assert.deepEqual(await readdir(root), ["specs", "workflow"]);
  assert.deepEqual(await readdir(join(root, "specs")), ["existing.spec"]);
});
