import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { formatWorkflowRepository } from "../workflow-cli/repair-format.js";

function fixture(path: string): string {
  return fileURLToPath(new URL(`../../test/fixtures/${path}`, import.meta.url));
}

async function writeRepositoryFile(
  root: string,
  path: string,
  content: string,
): Promise<void> {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

test("format check and write align workflow Markdown tables transactionally", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-markdown-format-"));
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = join(root, "state");
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(root, { recursive: true, force: true });
  });

  const tableSource = [
    "# Exploration",
    "",
    "| Name | Longer |",
    "| --- | --- |",
    "| A | B |",
    "",
    "```text",
    "| Keep | This |",
    "| --- | --- |",
    "| Unformatted | In a fence |",
    "```",
    "",
  ].join("\n");
  const fencedSpec = await readFile(
    fixture("expected/actor-lifecycle.spec"),
    "utf8",
  );
  const fencedMarkdown = [
    "# Existing Spec wrapper",
    "",
    "| Keep | This |",
    "| --- | --- |",
    "| Unformatted | Outside the Spec |",
    "",
    "```spec",
    fencedSpec.trimEnd(),
    "```",
    "",
  ].join("\n");
  await writeRepositoryFile(root, "workflow/spec.index", "");
  await writeRepositoryFile(root, "workflow/exploration.md", tableSource);
  await writeRepositoryFile(root, "workflow/existing-spec.md", fencedMarkdown);
  await writeRepositoryFile(root, "notes.md", tableSource);

  const check = await formatWorkflowRepository(root, { write: false });
  assert.deepEqual(check.files, ["workflow/exploration.md"]);
  assert.equal(check.written, false);
  assert.equal(
    await readFile(join(root, "workflow/exploration.md"), "utf8"),
    tableSource,
  );

  const write = await formatWorkflowRepository(root, { write: true });
  assert.deepEqual(write.files, ["workflow/exploration.md"]);
  assert.equal(write.written, true);
  assert.equal(
    await readFile(join(root, "workflow/exploration.md"), "utf8"),
    [
      "# Exploration",
      "",
      "| Name | Longer |",
      "| ---- | ------ |",
      "| A    | B      |",
      "",
      "```text",
      "| Keep | This |",
      "| --- | --- |",
      "| Unformatted | In a fence |",
      "```",
      "",
    ].join("\n"),
  );
  assert.equal(
    await readFile(join(root, "workflow/existing-spec.md"), "utf8"),
    fencedMarkdown,
  );
  assert.equal(await readFile(join(root, "notes.md"), "utf8"), tableSource);
});
