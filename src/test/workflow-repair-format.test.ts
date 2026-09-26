import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { formatWorkflowRepository } from "../workflow-cli/repair-format.js";

function fixture(path: string): string {
  return fileURLToPath(new URL(`../../test/fixtures/${path}`, import.meta.url));
}

test("format repair surfaces injected backup cleanup warnings and retains the backup", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-format-cleanup-warning-"));
  const stateHome = await mkdtemp(join(tmpdir(), "workflow-format-cleanup-warning-state-"));
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(stateHome, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });

  const source = await readFile(fixture("input/actor-lifecycle.spec"), "utf8");
  const targetDirectory = join(root, "specs");
  await mkdir(targetDirectory);
  await writeFile(join(targetDirectory, "Actor.spec"), source, "utf8");

  const options = {
    path: "specs/Actor.spec",
    write: true,
    transactionOptions: {
      removeBackup: async () => {
        throw new Error("injected backup cleanup failure");
      },
    },
  } as unknown as Parameters<typeof formatWorkflowRepository>[1];
  const result = await formatWorkflowRepository(root, options);
  const cleanupWarnings = (result as typeof result & { cleanupWarnings: readonly string[] })
    .cleanupWarnings;

  assert.equal(result.written, true);
  assert.equal(cleanupWarnings.length, 1);
  assert.match(cleanupWarnings[0]!, /Committed specs\/Actor\.spec, but could not remove backup/);
  assert.notEqual(await readFile(join(targetDirectory, "Actor.spec"), "utf8"), source);

  const backup = (await readdir(targetDirectory)).find((name) => name.endsWith(".bak"));
  assert.ok(backup, "the committed update's backup remains visible for recovery");
  assert.equal(await readFile(join(targetDirectory, backup), "utf8"), source);
});
