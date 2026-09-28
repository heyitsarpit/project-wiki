import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { runWorkflowJsonProtocol } from "../workflow-application.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

const importedContent = [
  "spec Imported",
  "status proposed",
  "basis imported from portability",
  "location design/imported.spec",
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

test("data argv import uses the shared service, supports dry-run, and exports without spec.index", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-data-cli-"));
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  await mkdir(root);
  await writeFile(join(root, "spec.index"), "", "utf8");
  const envelope = {
    format: "code-spec-workflow-data",
    version: 1,
    files: [{ path: "specs/Imported.spec", content: importedContent }],
  };

  const dryRun = runCli(
    sandbox,
    ["data", "import", "--dry-run", "--json", "--root", root],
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
    ["spec.index", "specs/Imported.spec"],
  );
  assert.equal(await readFile(join(root, "spec.index"), "utf8"), "");
  await assert.rejects(readFile(join(root, "specs/Imported.spec"), "utf8"), {
    code: "ENOENT",
  });

  const imported = runCli(
    sandbox,
    ["data", "import", "--json", "--root", root],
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
    command: "data import",
    root,
    diagnostics: [],
    preview: [
      {
        path: "spec.index",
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
    ],
    written: true,
    cleanupWarnings: [],
  });

  const protocolRoot = join(sandbox, "protocol-repo");
  await mkdir(protocolRoot);
  await writeFile(join(protocolRoot, "spec.index"), "", "utf8");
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
    await readFile(join(root, "spec.index"), "utf8"),
    "specs/Imported.spec\n",
  );

  const noOp = runCli(
    sandbox,
    ["data", "import", "--json", "--root", root],
    JSON.stringify(envelope),
  );
  assert.equal(noOp.status, 0, noOp.stderr);
  assert.deepEqual(JSON.parse(noOp.stdout) as unknown, {
    ok: true,
    command: "data import",
    root,
    diagnostics: [],
    preview: [],
    written: false,
    cleanupWarnings: [],
  });

  const conflict = runCli(
    sandbox,
    ["data", "import", "--json", "--root", root],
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

  const exported = runCli(sandbox, ["data", "export", "--root", root]);
  assert.equal(exported.status, 0, exported.stderr);
  assert.equal(exported.stderr, "");
  assert.deepEqual(JSON.parse(exported.stdout) as unknown, {
    ...envelope,
    files: [{ path: "specs/Imported.spec", content: importedContent }],
  });

  const outputPath = join(sandbox, "portable.json");
  const exportedToFile = runCli(sandbox, [
    "data",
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
    "data",
    "import",
    "extra-argument",
    "--root",
    root,
  ]);
  assert.equal(invalidUsage.status, 2);
  assert.equal(invalidUsage.stdout, "");
  assert.ok(invalidUsage.stderr.includes("Usage: workflow data import"));
});
