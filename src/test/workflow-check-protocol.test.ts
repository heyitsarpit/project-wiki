import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

test("workflow check JSON emits the versioned check result envelope", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-check-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "spec.index"), "", "utf8");

  const result = spawnSync(
    process.execPath,
    [cli, "check", "--root", root, "--json"],
    { encoding: "utf8" },
  );

  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    version: 1,
    op: "check",
    root,
    ok: true,
    data: { diagnostics: [] },
  });
});

test("explicit JSON stdin check matches the argv check result", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-check-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "spec.index"), "", "utf8");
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
  assert.equal(stdin.stdout, argv.stdout);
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
    assert.equal(stdin.stderr, "");
    assert.equal(stdin.stdout, argv.stdout);
    assert.equal(JSON.parse(stdin.stdout).root, checkRoot);
  }
});

test("workflow --json returns an error envelope for an unsupported version", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-check-protocol-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "spec.index"), "", "utf8");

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
  await writeFile(join(root, "spec.index"), "", "utf8");
  const request = JSON.stringify({ version: 1, op: "check", root });

  const result = spawnSync(process.execPath, [cli], {
    encoding: "utf8",
    input: request,
  });

  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Usage: workflow/);
});
