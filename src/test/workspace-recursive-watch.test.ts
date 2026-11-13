import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { WorkflowWorkspace } from "../workflow-workspace.js";

test(
  "native recursive watching uses two handles and observes newly nested Plans",
  {
    skip: process.platform !== "darwin" && process.platform !== "win32",
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "workflow-recursive-watch-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    for (let i = 0; i < 30; i++)
      await mkdir(join(root, `source/package-${i}/src`), { recursive: true });
    await mkdir(join(root, "wiki"));
    const workspace = await WorkflowWorkspace.open(root);
    t.after(() => workspace.close());
    await workspace.startWatching();
    // Two handles, independent of the 30 source packages: the repository root (shallow) and the
    // records folder (recursive). Source directories never get their own handle.
    assert.equal(workspace.activeWatcherCount, 2);
    const path = "wiki/plans/new/deep/Example.plan";
    const changed = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error("Nested Plan event not observed"));
      }, 5000);
      const unsubscribe = workspace.subscribe((event) => {
        if (!event.changedPaths.includes(path)) return;
        clearTimeout(timer);
        unsubscribe();
        resolve();
      });
    });
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(
      join(root, path),
      "plan Example\ntitle Example\ngoal\n    Observe nested creation.\n",
    );
    await changed;
    assert.equal(workspace.snapshot.discovery.plans[0]?.path, path);
    workspace.close();
    assert.equal(workspace.activeWatcherCount, 0);
  },
);
