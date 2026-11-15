import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { createWorkflowApplicationService } from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";

const service = createWorkflowApplicationService();

async function cli(args: readonly string[]) {
  let stderr = "";
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  }) as typeof process.stderr.write;
  try {
    const status = await runWorkflowCli(args, {
      applicationService: service,
      now: () => new Date("2026-11-15T12:00:00Z"),
    });
    return { status, stderr };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

const words = Array.from({ length: 40 }, (_, index) => `word${index}`).join(
  " ",
);

async function repository(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-edit-wrap-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries({
    "wiki/tasks/E/epic.task": "epic E\ntitle E\nstatus active\n",
    "wiki/tasks/E/log.task": "log E\n",
    "wiki/tasks/E/P1.task": [
      "phase P1",
      "title One",
      "tasks",
      "    T1",
      "        title     Build it",
      "        status    open",
      "        priority  high",
      "",
    ].join("\n"),
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  assert.equal((await cli(["format", "--write", "--root", root])).status, 0);
  return root;
}

const tooLong = (source: string) =>
  source.split("\n").filter((line) => line.length > 120);

test("edit writes a long Task comment already wrapped to 120 columns", async (t) => {
  const root = await repository(t);
  const edited = await cli([
    "edit",
    "@task.E.T1",
    "--now",
    "--text",
    `comment=${words}`,
    "--root",
    root,
  ]);
  assert.equal(edited.status, 0, edited.stderr);
  const source = await readFile(join(root, "wiki/tasks/E/P1.task"), "utf8");
  assert.deepEqual(tooLong(source), []);
  assert.ok(source.includes("word39"));
  const again = await cli(["format", "--check", "--root", root]);
  assert.equal(again.status, 0, "edit leaves the file formatted");
});

test("edit writes a long Epic note already wrapped to 120 columns", async (t) => {
  const root = await repository(t);
  const edited = await cli([
    "edit",
    "@epic.E",
    "--now",
    "--text",
    `note=${words}`,
    "--root",
    root,
  ]);
  assert.equal(edited.status, 0, edited.stderr);
  const source = await readFile(join(root, "wiki/tasks/E/log.task"), "utf8");
  assert.deepEqual(tooLong(source), []);
  assert.ok(source.includes("word39"));
  const again = await cli(["format", "--check", "--root", root]);
  assert.equal(again.status, 0, "edit leaves the file formatted");
});
