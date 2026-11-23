import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  checkRepositoryWithDiscovery,
  readCheckedRepositorySnapshot,
} from "../checked-repository.js";
import { codeSpanLinkWarnings } from "../workflow-links.js";

test("a code span that is one link to an existing record is a warning", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "code-span-link-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "wiki/plans"), { recursive: true });
  await writeFile(
    join(root, "wiki/plans/Roadmap.plan"),
    [
      "plan Roadmap",
      "title   Roadmap",
      "goal",
      "    Real: left `@plan.Roadmap.O1` here.",
      "    Syntax: write `@plan.Name.O1` for an item.",
      "    Dangling: `@plan.Roadmap.O9` names nothing.",
      "    Command: `wk show @plan.Roadmap.O1 --tree` is a command.",
      "    Two: `@plan.Roadmap.O1 @plan.Roadmap` is not one link.",
      "    Fenced:",
      "    ```",
      "    `@plan.Roadmap.O1`",
      "    ```",
      "outcomes",
      "    O1  Outcome",
      "",
    ].join("\n"),
  );
  const checked = await checkRepositoryWithDiscovery(root);
  const data = readCheckedRepositorySnapshot(checked);
  assert.ok(data);
  const warnings = codeSpanLinkWarnings(data.discovery);
  assert.deepEqual(
    warnings.map(({ code, filePath, line }) => ({ code, filePath, line })),
    [{ code: "CODE_SPAN_LINK", filePath: "wiki/plans/Roadmap.plan", line: 4 }],
  );
});
