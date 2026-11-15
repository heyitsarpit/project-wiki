import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { createWorkflowApplicationService } from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";

const service = createWorkflowApplicationService();

async function format(root: string): Promise<string> {
  let stdout = "";
  const out = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  }) as typeof process.stdout.write;
  try {
    const status = await runWorkflowCli(["format", "--write", "--root", root], {
      applicationService: service,
    });
    assert.equal(status, 0);
    return stdout;
  } finally {
    process.stdout.write = out;
  }
}

async function repository(
  t: test.TestContext,
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-format-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries({
    "wiki/tasks/E/epic.task": "epic E\ntitle E\nstatus active\n",
    ...files,
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  return root;
}

const task = (extra: string) =>
  [
    "phase P1",
    "title One",
    "tasks",
    "    T1",
    "        title     A",
    "        status    open",
    "        priority  high",
    "    T2",
    "        title     B",
    "        status    open",
    "        priority  high",
    "    T3",
    "        title     C",
    "        status    open",
    "        priority  high",
    extra,
    "",
  ].join("\n");

test("format twice on any repository changes nothing the second time", async (t) => {
  const root = await repository(t, {
    "wiki/tasks/E/P1.task": task(
      `        comment 2026-11-15T13:12:39Z\n            ${"alpha bravo charlie ".repeat(20)}`,
    ),
    "wiki/specs/split.md":
      "# Areas\n\n| Area | Phase |\n|--|--|\n| Reads built later (unproved) | P3, when the operations module reaches them |\n| Streams | P5 |\n",
  });
  assert.match(await format(root), /Formatted/);
  const once = await readFile(join(root, "wiki/tasks/E/P1.task"), "utf8");
  assert.match(await format(root), /No formatting changes needed/);
  assert.equal(
    await readFile(join(root, "wiki/tasks/E/P1.task"), "utf8"),
    once,
  );
});

test("format leaves fenced code, indented or quoted or in a list, byte for byte", async (t) => {
  const markdown =
    "# T\n\n> ```text\n> a trailing   \n> ```\n\n1. step\n\n   ```text\n   | a | b |\n   |--|--|\n   | long cell here | x |   \n   ```\n\n````md\n```\nx   \n```\n````\n\n~~~\ny   \n~~~\n\n```text\nunclosed   \n";
  const root = await repository(t, { "wiki/specs/code.md": markdown });
  await format(root);
  assert.equal(
    await readFile(join(root, "wiki/specs/code.md"), "utf8"),
    markdown,
  );
});

test("a long comment wraps to 120 columns with no orphan word and no extra blank space", async (t) => {
  const text =
    "Requirements (first commit): 11 checks, one per acceptance item, each red today because `src/host/testing/` has no Story, Fake or run and `src/host/inspect.ts` no cut; rules are the Stories rules, expected results from the core rules. Tests live in `tests/stories/` (the tooling) and `tests/transfers/`, `tests/pay/` (the fixtures).";
  const root = await repository(t, {
    "wiki/tasks/E/P1.task": task(
      `        comment 2026-11-15T13:12:39Z\n            ${text}`,
    ),
  });
  await format(root);
  const lines = (await readFile(join(root, "wiki/tasks/E/P1.task"), "utf8"))
    .split("\n")
    .filter((line) => line.startsWith("            "));
  assert.ok(lines.length > 1);
  assert.ok(lines.every((line) => line.length <= 120));
  assert.ok(
    lines.every((line) => line.trim().includes(" ")),
    "no line holds a single word",
  );
  assert.equal(
    lines
      .map((line) => line.trim())
      .join(" ")
      .replace(/\s+/g, " "),
    text,
    "the words are unchanged",
  );
});

test("blocked_by written as @T1 and @task.E.T2 is formatted to one form", async (t) => {
  const root = await repository(t, {
    "wiki/tasks/E/P1.task": task("        blocked_by  [@T1, @task.E.T2]"),
  });
  await format(root);
  const source = await readFile(join(root, "wiki/tasks/E/P1.task"), "utf8");
  assert.match(source, /blocked_by +\[@T1, @T2\]/);
});
