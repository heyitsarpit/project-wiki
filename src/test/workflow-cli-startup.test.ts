import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const packagedCli = fileURLToPath(
  new URL("../workflow-cli/workflow-cli-bootstrap.mjs", import.meta.url),
);
const effectCli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

function invoke(cli: string, args: readonly string[]) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
}

function invokeTracingImports(
  cli: string,
  args: readonly string[],
  trace: string,
) {
  const probe = `import { registerHooks } from "node:module";
import { appendFileSync } from "node:fs";
const heavyModules = ["effect", "fs-ext", "langium"];
registerHooks({
  resolve(specifier, context, nextResolve) {
    const importsApplication = specifier.startsWith("./workflow-cli-") && specifier.endsWith(".mjs");
    const importsRuntimeDependency = heavyModules.some((name) => specifier === name || specifier.startsWith(name + "/"));
    if (importsApplication || importsRuntimeDependency) {
      appendFileSync(process.env.WORKFLOW_IMPORT_TRACE, specifier + String.fromCharCode(10));
    }
    return nextResolve(specifier, context);
  },
});`;
  const preload = `data:text/javascript,${encodeURIComponent(probe)}`;
  return spawnSync(process.execPath, ["--import", preload, cli, ...args], {
    encoding: "utf8",
    env: { ...process.env, WORKFLOW_IMPORT_TRACE: trace },
  });
}

function assertParity(args: readonly string[]) {
  const fast = invoke(packagedCli, args);
  const effect = invoke(effectCli, args);
  assert.equal(fast.status, effect.status, args.join(" "));
  assert.equal(fast.stdout, effect.stdout, args.join(" "));
  assert.equal(fast.stderr, effect.stderr, args.join(" "));
}

test("workflow root help and version startup paths match Effect byte-for-byte", () => {
  for (const args of [["--version"], ["-v"], ["--help"], ["-h"]]) {
    assertParity(args);
  }
});

test("workflow root help and version avoid loading runtime dependencies", async () => {
  const temporaryDirectory = await mkdtemp(
    join(tmpdir(), "workflow-cli-bootstrap-test-"),
  );
  try {
    for (const args of [["--version"], ["-v"], ["--help"], ["-h"]]) {
      const trace = join(temporaryDirectory, `imports-${args[0]}.txt`);
      const result = invokeTracingImports(packagedCli, args, trace);
      assert.equal(result.status, 0, result.stderr);
      await assert.rejects(readFile(trace, "utf8"), { code: "ENOENT" });
    }
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test("workflow bootstrap keeps non-fast-path argument semantics", () => {
  for (const args of [
    ["--json", "--help"],
    ["query", "list", "--help"],
    ["--help", "-h"],
    ["--version", "--version"],
  ]) {
    assertParity(args);
  }
});

test("workflow bootstrap dispatches real commands through Effect", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-cli-bootstrap-smoke-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "spec.index"), "", "utf8");

  const args = ["check", "--root", root, "--json"];
  const packed = invoke(packagedCli, args);
  const effect = invoke(effectCli, args);
  assert.equal(packed.status, effect.status);
  assert.equal(packed.stdout, effect.stdout);
  assert.equal(packed.stderr, effect.stderr);
  assert.equal(packed.status, 0);
});
