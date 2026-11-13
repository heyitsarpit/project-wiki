import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { CLI_NAME } from "../workflow-cli/program.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

test("workflow check --json preserves the legacy argv result shape", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-check-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");

  const result = spawnSync(
    process.execPath,
    [cli, "check", "--root", root, "--json"],
    { encoding: "utf8" },
  );

  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    command: "check",
    root,
    diagnostics: [],
  });
});

test("explicit JSON stdin uses the versioned envelope for the same check", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-check-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const request = JSON.stringify({ version: 1, op: "check", root });

  const argv = spawnSync(
    process.execPath,
    [cli, "check", "--root", root, "--json"],
    { encoding: "utf8" },
  );
  const stdin = spawnSync(process.execPath, [cli, "--json"], {
    encoding: "utf8",
    input: request,
  });

  assert.equal(argv.status, 0);
  assert.equal(stdin.status, 0);
  assert.equal(stdin.stderr, "");
  assert.deepEqual(JSON.parse(argv.stdout), {
    ok: true,
    command: "check",
    root,
    diagnostics: [],
  });
  assert.deepEqual(JSON.parse(stdin.stdout), {
    version: 1,
    op: "check",
    root,
    ok: true,
    data: { diagnostics: [] },
  });
});

test("JSON check transports agree on invalid repositories and handled failures", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-check-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const missingRoot = join(root, "missing");

  for (const checkRoot of [root, missingRoot]) {
    const argv = spawnSync(
      process.execPath,
      [cli, "check", "--root", checkRoot, "--json"],
      { encoding: "utf8" },
    );
    const stdin = spawnSync(process.execPath, [cli, "--json"], {
      encoding: "utf8",
      input: JSON.stringify({ version: 1, op: "check", root: checkRoot }),
    });

    assert.equal(argv.status, 1);
    assert.equal(stdin.status, 1);
    if (checkRoot === root) {
      assert.equal(argv.stderr, "");
      assert.equal(stdin.stderr, "");
      const argvResult = JSON.parse(argv.stdout) as {
        readonly ok: boolean;
        readonly command: string;
        readonly root: string;
        readonly diagnostics: readonly { readonly code: string }[];
      };
      const stdinResult = JSON.parse(stdin.stdout) as {
        readonly version: number;
        readonly op: string;
        readonly root: string;
        readonly ok: boolean;
        readonly data: {
          readonly diagnostics: readonly { readonly code: string }[];
        };
      };
      assert.equal(argvResult.command, "check");
      assert.equal(argvResult.root, checkRoot);
      assert.equal(stdinResult.root, checkRoot);
      assert.equal(stdinResult.ok, argvResult.ok);
      assert.deepEqual(stdinResult.data.diagnostics, argvResult.diagnostics);
    } else {
      assert.equal(argv.stdout, "");
      assert.match(argv.stderr, new RegExp(checkRoot));
      assert.equal(stdin.stderr, "");
      assert.deepEqual(JSON.parse(stdin.stdout), {
        version: 1,
        op: "check",
        root: checkRoot,
        ok: false,
        error: {
          code: "CHECK_FAILED",
          message: `Repository root does not exist: ${checkRoot}`,
        },
      });
    }
  }
});

test("workflow --json returns an error envelope for an unsupported version", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-check-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");

  const result = spawnSync(process.execPath, [cli, "--json"], {
    encoding: "utf8",
    input: JSON.stringify({
      version: 4,
      op: "check",
      root,
      requestId: "unsupported-version",
    }),
  });

  assert.equal(result.status, 2);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    version: 1,
    op: "check",
    root,
    requestId: "unsupported-version",
    ok: false,
    error: {
      code: "UNSUPPORTED_VERSION",
      message: "Protocol version 4 is not supported.",
    },
  });
});

test("piped stdin does not select JSON protocol mode without --json", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-check-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const request = JSON.stringify({ version: 1, op: "check", root });

  const result = spawnSync(process.execPath, [cli], {
    encoding: "utf8",
    input: request,
  });

  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, new RegExp(`Usage: ${CLI_NAME}`));
});
