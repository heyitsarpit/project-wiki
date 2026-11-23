import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { SpecdEditorSession } from "../specd-editor.js";
import { WorkflowWorkspace } from "../workflow-workspace.js";

const example = fileURLToPath(
  new URL("../../examples/kitchen-sink/", import.meta.url),
);

test("a whole-Spec link in Task prose goes to the Spec", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "specd-editor-spec-link-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(example, root, { recursive: true });
  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const editor = new SpecdEditorSession(workspace);

  const path = "wiki/tasks/KS/epic.task";
  const lines = (await readFile(join(root, path), "utf8")).split("\n");
  const line = lines.findIndex((text) => text.includes("The design is @spec."));
  assert.notEqual(line, -1);
  const character = lines[line]!.indexOf("@spec.KitchenSink") + 3;

  const definition = await editor.definition({
    path,
    position: { line, character },
  });
  assert.equal(definition?.target.path, "wiki/specs/KitchenSink.spec");
  const hover = await editor.hover({ path, position: { line, character } });
  assert.ok(hover, "the link hovers");
});
