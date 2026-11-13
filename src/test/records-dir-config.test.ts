import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_RECORDS_DIR,
  RECORDS_DIR,
  configureRecordsDir,
  readRecordsDir,
  recordsDirProblem,
} from "../records-dir.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

function run(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
  });
}

function tempRoot(config?: string): string {
  const root = mkdtempSync(join(tmpdir(), "wk-config-"));
  if (config !== undefined) writeFileSync(join(root, "wk.config.json"), config);
  return root;
}

test("records dir defaults to wiki without a config file", () => {
  assert.equal(readRecordsDir(tempRoot()), DEFAULT_RECORDS_DIR);
  assert.equal(readRecordsDir(tempRoot("{}")), DEFAULT_RECORDS_DIR);
});

test("records dir reads dir from wk.config.json", () => {
  assert.equal(readRecordsDir(tempRoot('{"dir":"notes/wk"}')), "notes/wk");
});

test("records dir rejects unsafe or malformed values", () => {
  for (const bad of ["", "/abs", "../up", "a/../b", "a//b", ".git", "x/node_modules", "a\\b", 3])
    assert.ok(recordsDirProblem(bad), `expected ${String(bad)} rejected`);
  assert.throws(() => readRecordsDir(tempRoot("{nope")), /not valid JSON/);
  assert.throws(() => readRecordsDir(tempRoot('{"dir":"../x"}')), /wk.config.json/);
});

test("configureRecordsDir follows the root it is given, in turn", () => {
  configureRecordsDir(tempRoot('{"dir":"first"}'));
  assert.equal(RECORDS_DIR, "first");
  configureRecordsDir(tempRoot('{"dir":"second"}'));
  assert.equal(RECORDS_DIR, "second");
  configureRecordsDir(tempRoot());
  assert.equal(RECORDS_DIR, DEFAULT_RECORDS_DIR);
});

test("init --dir writes config and a custom folder; check then passes", () => {
  const root = tempRoot();
  const init = run(root, "init", "--dir", "docs-wiki");
  assert.equal(init.status, 0, init.stderr + init.stdout);
  assert.deepEqual(JSON.parse(readFileSync(join(root, "wk.config.json"), "utf8")), {
    dir: "docs-wiki",
  });
  for (const sub of ["", "/plans", "/tasks"])
    assert.ok(existsSync(join(root, `docs-wiki${sub}`)), sub);
  assert.equal(existsSync(join(root, "wiki")), false);
  const check = run(root, "check");
  assert.equal(check.status, 0, check.stderr + check.stdout);
});

test("init without --dir uses wiki and writes no config", () => {
  const root = tempRoot();
  assert.equal(run(root, "init").status, 0);
  assert.ok(existsSync(join(root, "wiki/tasks")));
  assert.equal(existsSync(join(root, "wk.config.json")), false);
});

test("init refuses a --dir that conflicts with existing config", () => {
  const root = tempRoot('{"dir":"kept"}');
  const result = run(root, "init", "--dir", "other");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /resolves dir to "kept"/);
  assert.equal(existsSync(join(root, "other")), false);
});
