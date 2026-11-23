import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

import { fixCodeSpanLinks } from "../code-span-link-fix.js";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

const plan = [
  "plan Roadmap",
  "title   Roadmap",
  "goal",
  "    Two: `@plan.Roadmap.O1` and `@plan.Roadmap` here; `@plan.Roadmap.O1`.",
  "    Joined: `@plan.Roadmap.O1`s would merge into the link.",
  "    Syntax: write `@plan.Name.O1` for an item.",
  "    Fenced:",
  "    ```",
  "    `@plan.Roadmap.O1`",
  "    ```",
  "outcomes",
  "    O1  Outcome",
  "",
].join("\n");

async function repository(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "code-span-link-fix-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "wiki/plans"), { recursive: true });
  await writeFile(join(root, "wiki/plans/Roadmap.plan"), plan);
  return root;
}

test("fix unwraps every safe code-span link and nothing else", async (t) => {
  const root = await repository(t);
  const result = await fixCodeSpanLinks(root);
  assert.deepEqual(result, { fixed: 3, files: ["wiki/plans/Roadmap.plan"] });
  assert.equal(
    await readFile(join(root, "wiki/plans/Roadmap.plan"), "utf8"),
    plan
      .replace(
        "`@plan.Roadmap.O1` and `@plan.Roadmap` here; `@plan.Roadmap.O1`.",
        "@plan.Roadmap.O1 and @plan.Roadmap here; @plan.Roadmap.O1.",
      ),
  );
  assert.deepEqual(await fixCodeSpanLinks(root), { fixed: 0, files: [] });
});

test("check names the fix under the warnings and --fix clears them", async (t) => {
  const root = await repository(t);
  const before = await run("node", [cli, "check", root]);
  assert.match(before.stderr, /CODE_SPAN_LINK/);
  assert.match(
    before.stderr,
    /3 of these warnings are auto-fixable: run `wk check --fix`\.\n$/,
  );
  const fixed = await run("node", [cli, "check", "--fix", root]);
  assert.match(fixed.stderr, /Fixed 3 links in 1 file/);
  assert.doesNotMatch(fixed.stderr, /auto-fixable/);
  assert.match(fixed.stdout, /Repository is valid/);
});
