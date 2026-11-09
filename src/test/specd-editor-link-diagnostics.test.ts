import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SpecdEditorSession } from "../specd-editor.js";
import { WorkflowWorkspace } from "../workflow-workspace.js";

test("editor diagnostics for prose, code and skill links sit on the link itself", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "specd-editor-links-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow/plans"), { recursive: true });
  await mkdir(join(root, "skills/to-spec"), { recursive: true });
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "workflow/config.json"),
    '{ "skills": ["skills"] }\n',
  );
  await writeFile(
    join(root, "skills/to-spec/SKILL.md"),
    "# To spec\n\n## Rules\n",
  );
  await writeFile(join(root, "src/a.ts"), "export const a = 1;\n");
  const lines = [
    "plan Roadmap",
    "title   Roadmap",
    "goal",
    "    Valid: @O1, code:src/a.ts#a, skill:to-spec#rules and `@O9` in code.",
    "    Dangling record @plan.Roadmap.O9 here.",
    "    See code:src/a.ts and code:src/a.ts:99 here.",
    "    And skill:to-spec#missing here.",
    "outcomes",
    "    O1  Outcome",
    "",
  ];
  await writeFile(join(root, "workflow/plans/Roadmap.plan"), lines.join("\n"));

  const workspace = await WorkflowWorkspace.open(root);
  t.after(() => workspace.close());
  const analysis = await new SpecdEditorSession(workspace).analyze(
    "workflow/plans/Roadmap.plan",
  );
  const found = analysis.diagnostics
    .map(({ code, range }) => ({
      code,
      line: range.start.line + 1,
      text: lines[range.start.line]!.slice(
        range.start.character,
        range.end.character,
      ),
    }))
    .sort((left, right) => left.line - right.line);
  assert.deepEqual(found, [
    { code: "UNRESOLVED_PROSE_REFERENCE", line: 5, text: "@plan.Roadmap.O9" },
    { code: "UNRESOLVED_CODE_LINK", line: 6, text: "code:src/a.ts:99" },
    { code: "UNRESOLVED_SKILL_LINK", line: 7, text: "skill:to-spec#missing" },
  ]);
});
