import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CLI_NAME } from "../workflow-cli/program.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

test("spec help examples create and edit a valid specification", async (t) => {
  const help = spawnSync(process.execPath, [cli, "create", "spec", "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0, help.stderr);
  const example = help.stdout.match(
    new RegExp(`^\\s+(${CLI_NAME} create spec --id .+)$`, "m"),
  )?.[1];
  assert.ok(example, "help includes a create spec example");

  const sandbox = await mkdtemp(join(tmpdir(), "workflow-spec-help-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repository");
  await mkdir(join(root, "specs", "runtime"), { recursive: true });
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks"), { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "");

  const created = spawnSync(
    process.execPath,
    [cli, ...example.split(/\s+/).slice(1), "--root", root],
    {
      encoding: "utf8",
      cwd: sandbox,
      env: { ...process.env, XDG_STATE_HOME: join(sandbox, "state") },
    },
  );
  assert.equal(created.status, 0, created.stderr);
  assert.match(
    await readFile(join(root, "specs", "runtime", "Runtime.spec"), "utf8"),
    /^status\s+proposed$/m,
  );
  assert.equal(
    await readFile(join(root, "workflow/spec.index"), "utf8"),
    "specs/runtime/Runtime.spec\n",
  );
  const specPath = join(root, "specs", "runtime", "Runtime.spec");
  await writeFile(
    specPath,
    (await readFile(specPath, "utf8")).replace(
      /^location\s+runtime$/m,
      "location docs",
    ),
  );

  assert.match(await readFile(specPath, "utf8"), /^location\s+docs$/m);

  const editHelp = spawnSync(process.execPath, [cli, "edit", "--help"], {
    encoding: "utf8",
  });
  assert.equal(editHelp.status, 0, editHelp.stderr);
  assert.ok(!editHelp.stdout.includes("--file body="));
  const editExample = editHelp.stdout.match(
    new RegExp(`^\\s+(${CLI_NAME} edit @spec\\.Runtime .+)$`, "m"),
  )?.[1];
  assert.ok(editExample, "help includes a spec edit example");
  const edited = spawnSync(
    process.execPath,
    [cli, ...editExample.split(/\s+/).slice(1), "--root", root],
    {
      encoding: "utf8",
      cwd: sandbox,
      env: { ...process.env, XDG_STATE_HOME: join(sandbox, "state") },
    },
  );
  assert.equal(edited.status, 0, edited.stderr);
  assert.match(await readFile(specPath, "utf8"), /^location\s+runtime$/m);
});
