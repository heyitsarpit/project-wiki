import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SpecdEditorSession } from "../specd-editor.js";
import { WorkflowWorkspace } from "../workflow-workspace.js";

const logPath = "wiki/tasks/E/E.log";
const lines = [
  "log E",
  "",
  "note 2026-11-15T10:00:00Z",
  "    Built @task.E.T1 in code:src/a.ts#alpha; next code:src/new.ts? and @task.E.T9.",
  "",
  "note 2026-11-15T11:00:00Z",
  "    one",
  "    two",
  "    three",
  "    four",
  "",
];

async function session(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "specd-editor-log-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "wiki/tasks/E"), { recursive: true });
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src/a.ts"), "// top\nexport const alpha = 1;\n");
  await writeFile(
    join(root, "wiki/tasks/E/epic.task"),
    "epic E\ntitle E\nstatus active\n",
  );
  await writeFile(
    join(root, "wiki/tasks/E/P1.task"),
    "phase P1\ntitle One\ntasks\n    T1\n        title     Build\n        status    open\n        priority  high\n",
  );
  await writeFile(join(root, logPath), lines.join("\n"));
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const editor = new SpecdEditorSession(workspace);
  editor.open({ path: logPath, version: 1, text: lines.join("\n") });
  return editor;
}

const at = (needle: string) => ({
  line: 3,
  character: lines[3]!.indexOf(needle) + 2,
});

test("a .log note has definition, hover and diagnostics like a .task", async (t) => {
  const editor = await session(t);

  const record = await editor.definition({
    path: logPath,
    version: 1,
    position: at("@task.E.T1"),
  });
  assert.equal(record?.target.path, "wiki/tasks/E/P1.task");
  assert.equal(record?.target.line, 4);

  const code = await editor.definition({
    path: logPath,
    version: 1,
    position: at("code:src/a.ts#alpha"),
  });
  assert.deepEqual(
    [code?.target.path, code?.target.line],
    ["src/a.ts", 2],
    "a code link opens its file at the named text",
  );

  const planned = await editor.definition({
    path: logPath,
    version: 1,
    position: at("code:src/new.ts?"),
  });
  assert.equal(planned, undefined, "a planned file has nothing to open yet");

  const recordHover = await editor.hover({
    path: logPath,
    version: 1,
    position: at("@task.E.T1"),
  });
  assert.match(recordHover?.contents ?? "", /Build/);
  const codeHover = await editor.hover({
    path: logPath,
    version: 1,
    position: at("code:src/a.ts#alpha"),
  });
  assert.match(codeHover?.contents ?? "", /src\/a\.ts:2/);
  const plannedHover = await editor.hover({
    path: logPath,
    version: 1,
    position: at("code:src/new.ts?"),
  });
  assert.match(plannedHover?.contents ?? "", /not yet written/);

  const analysis = await editor.analyze(logPath, 1);
  const found = analysis.diagnostics
    .map(({ code: diagnostic, range }) => ({
      code: diagnostic,
      line: range.start.line + 1,
    }))
    .sort((left, right) => left.line - right.line);
  assert.deepEqual(found, [
    { code: "UNRESOLVED_PROSE_REFERENCE", line: 4 },
    { code: "LOG_BODY_LINES", line: 6 },
  ]);
});

test("a .log note links an Epic: definition opens its epic.task, hover shows it", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "specd-editor-log-epic-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "wiki/tasks/E"), { recursive: true });
  await writeFile(join(root, "wiki/tasks/E/epic.task"), "epic E\ntitle E\nstatus active\n");
  const text = ["log E", "", "note 2026-11-15T10:00:00Z", "    Opened @epic.E today.", ""].join("\n");
  await writeFile(join(root, logPath), text);
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const editor = new SpecdEditorSession(workspace);
  editor.open({ path: logPath, version: 1, text });
  const position = { line: 3, character: text.split("\n")[3]!.indexOf("@epic.E") + 3 };

  const found = await editor.definition({ path: logPath, version: 1, position });
  assert.deepEqual([found?.target.path, found?.target.line], ["wiki/tasks/E/epic.task", 1]);
  assert.ok(await editor.hover({ path: logPath, version: 1, position }), "an Epic link has a hover");
});
