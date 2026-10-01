import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

// A subprocess timeout also catches synchronous parser loops.
test("phase and task continuations progress without formatter metadata", () => {
  const source = [
    "phase P1",
    "title Phase title",
    "      continues here",
    "tasks",
    "  T1",
    "    priority high",
    "    status open",
    "    title Task title",
    "          continues here",
    "",
  ].join("\n");
  const moduleUrl = new URL("../workflow-artifacts.js", import.meta.url).href;
  const script = `
    import { parsePhaseTasks } from ${JSON.stringify(moduleUrl)};
    const result = parsePhaseTasks(${JSON.stringify(source)}, "workflow/tasks/Build/P1.task");
    process.stdout.write(JSON.stringify(result));
  `;
  const parsed = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    {
      encoding: "utf8",
      timeout: 5000,
    },
  );
  assert.ifError(parsed.error);
  assert.equal(parsed.status, 0, parsed.stderr);
  const result = JSON.parse(parsed.stdout);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.model.title, "Phase title\ncontinues here");
  assert.equal(result.model.tasks[0].title, "Task title\ncontinues here");
});
