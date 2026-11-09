import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { createWorkflowApplicationService } from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";
import { writeFile } from "./helpers/index-file.js";

const service = createWorkflowApplicationService();

export async function cli(args: readonly string[]) {
  let stdout = "";
  let stderr = "";
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  }) as typeof process.stderr.write;
  try {
    const status = await runWorkflowCli(args, { applicationService: service });
    return { status, stdout, stderr };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

export async function repository(
  t: test.TestContext,
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-drive-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries({
    "workflow/spec.index": "",
    ...files,
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents, "utf8");
  }
  return root;
}

const epicFile = [
  "epic         V3",
  "title        Flow",
  "status       active",
  "",
].join("\n");

test("edit refuses a note citing a missing code, skill or heading link", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epicFile,
    "workflow/real.md": "# Real\n",
  });
  const noteFile = join(root, "note.md");
  await writeFile(noteFile, "See code:nope.ts and skill:ghost.\n", "utf8");
  const before = await readFile(join(root, "workflow/tasks/V3/epic.task"));

  const bad = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2026-11-09T04:00:00Z",
    "--file",
    `note=${noteFile}`,
    "--root",
    root,
  ]);

  assert.equal(bad.status, 1);
  assert.match(bad.stderr + bad.stdout, /UNRESOLVED_CODE_LINK/);
  assert.deepEqual(
    await readFile(join(root, "workflow/tasks/V3/epic.task")),
    before,
  );

  await writeFile(noteFile, "See code:workflow/real.md.\n", "utf8");
  const good = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2026-11-09T04:00:00Z",
    "--file",
    `note=${noteFile}`,
    "--root",
    root,
  ]);
  assert.equal(good.status, 0);
});

test("an Epic skill pin must resolve to a library and one of its commits", async (t) => {
  const library = await mkdtemp(join(tmpdir(), "workflow-drive-lib-"));
  t.after(async () => rm(library, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", library, ...args], { encoding: "utf8" });
  git("init", "-q");
  await mkdir(join(library, "suite"), { recursive: true });
  await writeFile(join(library, "suite", "README.md"), "x\n", "utf8");
  git("add", ".");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-q",
    "-m",
    "init",
  );
  const revision = git("rev-parse", "--short=9", "HEAD").trim();
  const config = JSON.stringify({ skills: [join(library, "suite")] });
  const withSkill = (skill: string) =>
    repository(t, {
      "workflow/config.json": config,
      "workflow/tasks/V3/epic.task": `${epicFile}skill        ${skill}\n`,
    });

  const codes = async (skill: string) =>
    (await cli(["check", "--json", "--root", await withSkill(skill)])).stdout;

  assert.match(await codes("suite@" + revision), /"diagnostics":\[\]/);
  assert.match(await codes("suite@abcdef1"), /EPIC_SKILL_PIN_REVISION/);
  assert.match(await codes("ghost@" + revision), /EPIC_SKILL_PIN_UNRESOLVED/);
});

test("show prints a Task, a Plan and an Epic readably; next and list report unknown or blocked state", async (t) => {
  const root = await repository(t, {
    "workflow/plans/Road.plan":
      "plan Road\ntitle  Road\ngoal\n    Ship the road.\n\noutcomes\n    O1  The road is open.\n",
    "workflow/tasks/V3/epic.task": epicFile,
    "workflow/tasks/V3/P1.task": [
      "phase P1",
      "title First",
      "tasks",
      "    T1",
      "        title        First task",
      "        status       open",
      "        priority     high",
      "        description",
      "            Do the thing.",
      "        acceptance",
      "            It is done.",
      "        comment      2026-11-09T03:15:00Z",
      "            Started.",
      "",
    ].join("\n"),
  });

  const task = await cli(["show", "@task.V3.T1", "--root", root]);
  assert.match(task.stdout, /Description:\n    Do the thing\./);
  assert.match(task.stdout, /Acceptance:\n    It is done\./);
  assert.match(task.stdout, /2026-11-09T03:15:00Z Started\./);
  const json = await cli(["show", "@task.V3.T1", "--json", "--root", root]);
  assert.match(json.stdout, /"comments":\[\{"timestamp":"2026-11-09T03:15:00Z"/);
  const plan = await cli(["show", "@plan.Road", "--root", root]);
  assert.match(plan.stdout, /Goal:\n    Ship the road\./);
  assert.match(plan.stdout, /O1 {2}The road is open\./);

  const missing = await cli(["next", "--epic", "Nope", "--root", root]);
  assert.equal(missing.status, 1);
  const status = await cli(["list", "task", "--status", "bogus", "--root", root]);
  assert.equal(status.status, 1);
  const list = await cli(["list", "task", "--root", root]);
  assert.match(list.stdout, /\(P1\)\nTotal: 1 task\./);
  const refs = await cli(["refs", "@phase.V3.P1", "--root", root]);
  assert.equal(refs.status, 0);
  const none = await cli(["refs", "@phase.V3.P9", "--root", root]);
  assert.equal(none.status, 1);
});
