import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { withRepositoryLock } from "../repository-lock.js";
import { executeRepositoryMutation } from "../repository-mutation.js";

test("repository mutation coordinates lock, snapshot, proposal, validation, transaction, and postcondition", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-mutation-coordinator-"));
  const stateHome = await mkdtemp(join(tmpdir(), "workflow-mutation-state-"));
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(root, { recursive: true, force: true });
    await rm(stateHome, { recursive: true, force: true });
  });
  await writeFile(join(root, "spec.index"), "", "utf8");

  const stages: string[] = [];
  let competingWriterContended = false;
  const result = await executeRepositoryMutation(
    root,
    async (context) => ({
      changes: [{ path: "mutation.marker", expected: null, content: "done\n" }],
      validate: async () => {
        assert.equal(context.checkedSnapshot.result.ok, true);
        stages.push("validate-callback");
      },
      postcondition: async (transaction) => {
        assert.equal(transaction.written, true);
        const controller = new AbortController();
        await assert.rejects(
          withRepositoryLock(root, async () => undefined, {
            signal: controller.signal,
            onContended: () => {
              competingWriterContended = true;
              controller.abort(new Error("mutation lock is still held"));
            },
          }),
        );
        stages.push("postcondition-callback");
        return "committed";
      },
    }),
    { observer: { onStage: (stage) => stages.push(stage) } },
  );

  assert.equal(result, "committed");
  assert.equal(competingWriterContended, true);
  assert.equal(await readFile(join(root, "mutation.marker"), "utf8"), "done\n");
  assert.deepEqual(stages, [
    "lock-acquired",
    "snapshot-captured",
    "checked-admitted",
    "proposal-built",
    "validate-callback",
    "validated",
    "transaction-applied",
    "postcondition-callback",
    "postcondition-verified",
  ]);
});
