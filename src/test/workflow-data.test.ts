import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  exportWorkflowData,
  importWorkflowData,
  type WorkflowDataEnvelope,
  type WorkflowDataFile,
} from "../workflow-data.js";

async function withRepository<A>(
  callback: (root: string) => Promise<A>,
): Promise<A> {
  const root = await mkdtemp(join(tmpdir(), "workflow-data-repository-"));
  const stateHome = await mkdtemp(join(tmpdir(), "workflow-data-state-"));
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateHome;
  try {
    await mkdir(join(root, "wiki/specs"), { recursive: true });
    await mkdir(join(root, "wiki"), { recursive: true });
    return await callback(root);
  } finally {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(root, { recursive: true, force: true });
    await rm(stateHome, { recursive: true, force: true });
  }
}

function workflowData(
  files: readonly WorkflowDataFile[],
): WorkflowDataEnvelope {
  return { format: "code-spec-workflow-data", version: 1, files };
}

function specSource(name: string, basis = "data test"): string {
  return [
    `spec ${name}`,
    "status proposed",
    `basis ${basis}`,
    `location design/${name.toLowerCase()}.spec`,
    "",
  ].join("\n");
}

test("JSON export sorts workflow artifacts and omits nothing extra", async () => {
  await withRepository(async (root) => {
    await mkdir(join(root, "wiki/plans"), { recursive: true });
    await mkdir(join(root, "wiki/tasks/Build"), { recursive: true });
    const earlier = specSource("Earlier");
    const exported = specSource("Exported");
    const plan = [
      "plan Roadmap",
      "    title Workflow roadmap",
      "    goal",
      "        Deliver the workflow CLI.",
      "    outcomes",
      "        O1 Create phase and task records.",
      "",
    ].join("\n");
    const epic = [
      "epic Build",
      "    title Build the workflow CLI",
      "    status active",
      "",
    ].join("\n");
    const phase = [
      "phase P1",
      "    title Foundation",
      "",
      "    tasks",
      "        T1",
      "            title Parent task",
      "            status open",
      "            priority medium",
      "",
    ].join("\n");
    await writeFile(join(root, "wiki/specs/earlier.spec"), earlier, "utf8");
    await writeFile(join(root, "wiki/specs/exported.spec"), exported, "utf8");
    await writeFile(join(root, "wiki/plans/Roadmap.plan"), plan, "utf8");
    await writeFile(join(root, "wiki/tasks/Build/epic.task"), epic, "utf8");
    await writeFile(join(root, "wiki/tasks/Build/P1.task"), phase, "utf8");
    await writeFile(
      join(root, "README.md"),
      "not a workflow artifact\n",
      "utf8",
    );

    assert.deepEqual(await exportWorkflowData(root), {
      format: "code-spec-workflow-data",
      version: 1,
      files: [
        { path: "wiki/plans/Roadmap.plan", content: plan },
        { path: "wiki/specs/earlier.spec", content: earlier },
        { path: "wiki/specs/exported.spec", content: exported },
        { path: "wiki/tasks/Build/P1.task", content: phase },
        { path: "wiki/tasks/Build/epic.task", content: epic },
      ],
    });
  });
});

test("JSON export refuses a source snapshot changed during checked admission", async () => {
  await withRepository(async (root) => {
    const original = specSource("Snapshot", "export consistency");
    const changed = specSource("Snapshot", "changed concurrently");
    const path = join(root, "wiki/specs/snapshot.spec");
    await writeFile(path, original, "utf8");
    let changedDuringCheck = false;

    await assert.rejects(
      exportWorkflowData(root, {
        artifactObserver: {
          onLayoutParse: (kind) => {
            if (kind === "spec" && !changedDuringCheck) {
              changedDuringCheck = true;
              writeFileSync(path, changed, "utf8");
            }
          },
        },
      }),
      /Repository source changed after preflight: wiki\/specs\/snapshot\.spec/,
    );

    assert.equal(changedDuringCheck, true);
    assert.equal(await readFile(path, "utf8"), changed);
  });
});

test("JSON export envelope imports into another repository and round-trips", async () => {
  await withRepository(async (sourceRoot) => {
    const first = specSource("First");
    const second = specSource("Second");
    const plan = [
      "plan Roadmap",
      "    title Workflow roadmap",
      "    goal",
      "        Deliver the workflow CLI.",
      "    outcomes",
      "        O1 Create phase and task records.",
      "",
    ].join("\n");
    const epic = [
      "epic Build",
      "    title Build the workflow CLI",
      "    status active",
      "",
    ].join("\n");
    const phase = [
      "phase P1",
      "    title Foundation",
      "",
      "    tasks",
      "        T1",
      "            title Parent task",
      "            status open",
      "            priority medium",
      "",
    ].join("\n");
    await mkdir(join(sourceRoot, "wiki/plans"), { recursive: true });
    await mkdir(join(sourceRoot, "wiki/tasks/Build"), {
      recursive: true,
    });
    await writeFile(join(sourceRoot, "wiki/specs/first.spec"), first, "utf8");
    await writeFile(join(sourceRoot, "wiki/specs/second.spec"), second, "utf8");
    await writeFile(join(sourceRoot, "wiki/plans/Roadmap.plan"), plan, "utf8");
    await writeFile(
      join(sourceRoot, "wiki/tasks/Build/epic.task"),
      epic,
      "utf8",
    );
    await writeFile(
      join(sourceRoot, "wiki/tasks/Build/P1.task"),
      phase,
      "utf8",
    );
    const envelope = await exportWorkflowData(sourceRoot);

    await withRepository(async (targetRoot) => {
      const result = await importWorkflowData(targetRoot, envelope);

      assert.deepEqual(result.diagnostics, []);
      assert.equal(result.written, true);
      assert.deepEqual(await exportWorkflowData(targetRoot), envelope);
    });
  });
});

test("JSON import rolls back nested directories when a later install fails", async () => {
  await withRepository(async (root) => {
    const plan = [
      "plan Roadmap",
      "    title Workflow roadmap",
      "    goal",
      "        Deliver the workflow CLI.",
      "    outcomes",
      "        O1 Create phase and task records.",
      "",
    ].join("\n");
    const epic = [
      "epic Build",
      "    title Build the workflow CLI",
      "    status active",
      "",
    ].join("\n");
    let linkCalls = 0;

    await assert.rejects(
      importWorkflowData(
        root,
        workflowData([
          { path: "wiki/plans/Roadmap.plan", content: plan },
          { path: "wiki/tasks/Build/epic.task", content: epic },
        ]),
        {
          transactionOptions: {
            linkFile: async (from, to) => {
              linkCalls += 1;
              if (linkCalls === 2) {
                throw new Error("injected nested data install failure");
              }
              await link(from, to);
            },
          },
        },
      ),
      /injected nested data install failure/,
    );

    assert.equal(linkCalls, 2);
    assert.deepEqual(await readdir(root), ["wiki"]);
    assert.deepEqual(await readdir(join(root, "wiki")), ["specs"]);
    assert.deepEqual(await readdir(join(root, "wiki/specs")), []);
  });
});

test("JSON import adds files", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing");
    const imported = specSource("Imported");
    await writeFile(join(root, "wiki/specs/existing.spec"), existing, "utf8");

    const result = await importWorkflowData(
      root,
      workflowData([{ path: "wiki/specs/imported.spec", content: imported }]),
    );

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, true);
    assert.equal(
      await readFile(join(root, "wiki/specs/imported.spec"), "utf8"),
      imported,
    );
  });
});

test("JSON import treats identical path and content as a no-op", async () => {
  await withRepository(async (root) => {
    const content = specSource("Existing");
    await writeFile(join(root, "wiki/specs/existing.spec"), content, "utf8");

    const result = await importWorkflowData(
      root,
      workflowData([{ path: "wiki/specs/existing.spec", content }]),
    );

    assert.deepEqual(result.preview, []);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, false);
  });
});

test("JSON import refuses existing and repeated path-content conflicts", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing", "original");
    const conflicting = specSource("Existing", "changed");
    await writeFile(join(root, "wiki/specs/existing.spec"), existing, "utf8");

    const existingConflict = await importWorkflowData(
      root,
      workflowData([{ path: "wiki/specs/existing.spec", content: conflicting }]),
    );
    const repeatedPathConflict = await importWorkflowData(
      root,
      workflowData([
        { path: "wiki/specs/new.spec", content: specSource("New", "first") },
        { path: "wiki/specs/new.spec", content: specSource("New", "second") },
      ]),
    );

    assert.equal(existingConflict.diagnostics[0]?.code, "DATA_PATH_CONFLICT");
    assert.equal(
      repeatedPathConflict.diagnostics[0]?.code,
      "DATA_PATH_CONFLICT",
    );
    assert.equal(existingConflict.written, false);
    assert.equal(repeatedPathConflict.written, false);
    assert.deepEqual(existingConflict.preview, []);
    assert.deepEqual(repeatedPathConflict.preview, []);
    assert.equal(
      await readFile(join(root, "wiki/specs/existing.spec"), "utf8"),
      existing,
    );
    assert.deepEqual(await readdir(join(root, "wiki/specs")), ["existing.spec"]);
  });
});

test("JSON import validates and snapshots direct caller file values once", async () => {
  await withRepository(async (root) => {
    const content = specSource("Snapshot");
    let pathReads = 0;
    let contentReads = 0;
    const entry = Object.defineProperties(
      {},
      {
        path: {
          get: () => {
            pathReads += 1;
            return pathReads === 1 ? "wiki/specs/snapshot.spec" : "../outside.spec";
          },
        },
        content: {
          get: () => {
            contentReads += 1;
            return content;
          },
        },
      },
    );

    const result = await importWorkflowData(root, {
      format: "code-spec-workflow-data",
      version: 1,
      files: [entry as unknown as WorkflowDataFile],
    });

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, true);
    assert.equal(pathReads, 1);
    assert.equal(contentReads, 1);
    assert.equal(
      await readFile(join(root, "wiki/specs/snapshot.spec"), "utf8"),
      content,
    );
    await assert.rejects(readFile(join(root, "outside.spec"), "utf8"), {
      code: "ENOENT",
    });
  });
});

test("JSON import refuses duplicate IDs across the complete proposed repository", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing", "duplicate id");
    const duplicate = specSource("Existing", "imported duplicate");
    await writeFile(join(root, "wiki/specs/existing.spec"), existing, "utf8");

    const result = await importWorkflowData(
      root,
      workflowData([{ path: "wiki/specs/duplicate.spec", content: duplicate }]),
    );

    assert.ok(
      result.diagnostics.some(({ code }) => code === "DUPLICATE_SPEC_ID"),
    );
    assert.equal(result.written, false);
    assert.equal(
      await readFile(join(root, "wiki/specs/existing.spec"), "utf8"),
      existing,
    );
    await assert.rejects(readFile(join(root, "wiki/specs/duplicate.spec"), "utf8"), {
      code: "ENOENT",
    });
  });
});

test("JSON import refuses a new unresolved reference before any file is written", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing", "complete proposal");
    const dangling = [
      "spec Dangling",
      "status proposed",
      "basis complete proposal",
      "location design/dangling.spec",
      "derives_from [@task.Missing.T1]",
      "",
    ].join("\n");
    await writeFile(join(root, "wiki/specs/existing.spec"), existing, "utf8");

    const result = await importWorkflowData(
      root,
      workflowData([{ path: "wiki/specs/dangling.spec", content: dangling }]),
    );

    assert.ok(
      result.diagnostics.some(
        ({ code }) => code === "UNRESOLVED_TASK_REFERENCE",
      ),
    );
    assert.equal(result.written, false);
    await assert.rejects(readFile(join(root, "wiki/specs/dangling.spec"), "utf8"), {
      code: "ENOENT",
    });
  });
});

test("JSON import dry-run previews artifact and index without changing files", async () => {
  await withRepository(async (root) => {
    const content = specSource("Previewed", "dry run");

    const result = await importWorkflowData(
      root,
      workflowData([{ path: "wiki/specs/previewed.spec", content }]),
      { dryRun: true },
    );

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, false);
    assert.deepEqual(
      result.preview.map(({ path }) => path),
      ["wiki/specs/previewed.spec"],
    );
    await assert.rejects(readFile(join(root, "wiki/specs/previewed.spec"), "utf8"), {
      code: "ENOENT",
    });
  });
});

test("JSON import transaction failure rolls back every target", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing", "transaction rollback");
    const imported = specSource("Imported", "transaction rollback");
    await writeFile(join(root, "wiki/specs/existing.spec"), existing, "utf8");
    let linkCalls = 0;

    await assert.rejects(
      importWorkflowData(
        root,
        workflowData([
          { path: "wiki/specs/imported.spec", content: imported },
          {
            path: "wiki/specs/other.spec",
            content: specSource("Other", "transaction rollback"),
          },
        ]),
        {
          transactionOptions: {
            linkFile: async (from, to) => {
              linkCalls += 1;
              if (linkCalls === 2) {
                throw new Error("injected data install failure");
              }
              await link(from, to);
            },
          },
        },
      ),
      /injected data install failure/,
    );

    assert.equal(linkCalls, 2);
    assert.equal(
      await readFile(join(root, "wiki/specs/existing.spec"), "utf8"),
      existing,
    );
    assert.deepEqual(await readdir(root), ["wiki"]);
    assert.deepEqual(await readdir(join(root, "wiki/specs")), ["existing.spec"]);
  });
});

test("JSON import rejects reserved, unsafe, non-artifact, and malformed entries before writes", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing", "envelope guards");
    await writeFile(join(root, "wiki/specs/existing.spec"), existing, "utf8");
    const invalidEnvelopes: readonly unknown[] = [
      workflowData([{ path: "../escape.spec", content: "bad\n" }]),
      workflowData([{ path: "C:/escape.spec", content: "bad\n" }]),
      workflowData([{ path: "README.md", content: "not an artifact\n" }]),
      workflowData([
        { path: "node_modules/ignored.spec", content: "not discovered\n" },
      ]),
      workflowData([
        { path: "test/fixtures/ignored.spec", content: "not discovered\n" },
      ]),
      workflowData([{ path: ".spec", content: "not discovered\n" }]),
      {
        format: "code-spec-workflow-data",
        version: 1,
        files: [{ path: "wiki/specs/malformed.spec" }],
      },
    ];

    for (const envelope of invalidEnvelopes) {
      await assert.rejects(
        importWorkflowData(root, envelope as WorkflowDataEnvelope),
      );
      assert.equal(
        await readFile(join(root, "wiki/specs/existing.spec"), "utf8"),
        existing,
      );
      assert.deepEqual(await readdir(join(root, "wiki/specs")), ["existing.spec"]);
    }
  });
});

test("JSON import refuses a source snapshot changed after coordinator admission", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing", "import snapshot");
    const changed = specSource("Existing", "changed concurrently");
    const imported = specSource("Imported", "import snapshot");
    const path = join(root, "wiki/specs/existing.spec");
    await writeFile(path, existing, "utf8");
    let changedAfterAdmission = false;

    await assert.rejects(
      importWorkflowData(
        root,
        workflowData([{ path: "wiki/specs/imported.spec", content: imported }]),
        {
          mutationObserver: {
            onStage: (stage) => {
              if (stage === "checked-admitted" && !changedAfterAdmission) {
                changedAfterAdmission = true;
                writeFileSync(path, changed, "utf8");
              }
            },
          },
        },
      ),
      /Repository source changed after preflight: wiki\/specs\/existing\.spec/,
    );

    assert.equal(changedAfterAdmission, true);
    assert.equal(await readFile(path, "utf8"), changed);
    await assert.rejects(readFile(join(root, "wiki/specs/imported.spec"), "utf8"), {
      code: "ENOENT",
    });
  });
});

test("JSON import creates one shared missing artifact directory in its transaction", async () => {
  await withRepository(async (root) => {
    await mkdir(join(root, "wiki/tasks"), { recursive: true });
    const epic = [
      "epic Build",
      "    title Build the workflow CLI",
      "    status active",
      "",
    ].join("\n");
    const phase = [
      "phase P1",
      "    title Foundation",
      "",
      "    tasks",
      "        T1",
      "            title Parent task",
      "            status open",
      "            priority medium",
      "",
    ].join("\n");

    const result = await importWorkflowData(
      root,
      workflowData([
        { path: "wiki/tasks/Build/epic.task", content: epic },
        { path: "wiki/tasks/Build/P1.task", content: phase },
      ]),
    );

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, true);
    assert.equal(
      await readFile(join(root, "wiki/tasks/Build/epic.task"), "utf8"),
      epic,
    );
    assert.equal(
      await readFile(join(root, "wiki/tasks/Build/P1.task"), "utf8"),
      phase,
    );
  });
});
