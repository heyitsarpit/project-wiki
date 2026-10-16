import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
    ["list", "--help"],
    ["--help", "-h"],
    ["--version", "--version"],
  ]) {
    assertParity(args);
  }
});

test("workflow bootstrap dispatches real commands through Effect", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-cli-bootstrap-smoke-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");

  const args = ["check", "--root", root, "--json"];
  const packed = invoke(packagedCli, args);
  const effect = invoke(effectCli, args);
  assert.equal(packed.status, effect.status);
  assert.equal(packed.stdout, effect.stdout);
  assert.equal(packed.stderr, effect.stderr);
  assert.equal(packed.status, 0);
});

test("packed commands preserve parser and output contracts without external Effect", async (t) => {
  const isolated = await realpath(
    await mkdtemp(join(tmpdir(), "workflow-packed-effect-")),
  );
  t.after(async () => rm(isolated, { recursive: true, force: true }));
  const isolatedCli = join(isolated, "dist", "workflow-cli");
  await cp(dirname(packagedCli), isolatedCli, { recursive: true });
  const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
  await cp(join(packageRoot, "package.json"), join(isolated, "package.json"));
  await mkdir(join(isolated, "node_modules"));
  for (const dependency of ["langium", "fs-ext"]) {
    await symlink(
      join(packageRoot, "node_modules", dependency),
      join(isolated, "node_modules", dependency),
      process.platform === "win32" ? "junction" : "dir",
    );
  }
  const root = join(isolated, "repository");
  await mkdir(root);
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  for (const args of [
    ["check", "--root", root, "--json"],
    ["list", "task", "--root", root, "--json"],
    ["list", "--bogus"],
    ["--completions", "bash"],
    ["--json", "--help"],
  ]) {
    const expected = invoke(effectCli, args);
    const actual = invoke(
      join(isolatedCli, "workflow-cli-bootstrap.mjs"),
      args,
    );
    assert.equal(
      actual.status,
      expected.status,
      `${args.join(" ")}: ${actual.stderr}`,
    );
    assert.equal(actual.stdout, expected.stdout, args.join(" "));
    assert.equal(actual.stderr, expected.stderr, args.join(" "));
  }
});
