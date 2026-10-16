import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import {
  lstat,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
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
    await mkdir(join(root, "specs"), { recursive: true });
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

test("JSON export sorts workflow artifacts and omits workflow/spec.index", async () => {
  await withRepository(async (root) => {
    await mkdir(join(root, "workflow/plans"), { recursive: true });
    await mkdir(join(root, "workflow/tasks/Build"), { recursive: true });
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
    await writeFile(join(root, "specs/earlier.spec"), earlier, "utf8");
    await writeFile(join(root, "specs/exported.spec"), exported, "utf8");
    await writeFile(join(root, "workflow/plans/Roadmap.plan"), plan, "utf8");
    await writeFile(join(root, "workflow/tasks/Build/epic.task"), epic, "utf8");
    await writeFile(join(root, "workflow/tasks/Build/P1.task"), phase, "utf8");
    await writeFile(
      join(root, "workflow/spec.index"),
      "specs/earlier.spec\nspecs/exported.spec\n",
      "utf8",
    );
    await writeFile(
      join(root, "README.md"),
      "not a workflow artifact\n",
      "utf8",
    );

    assert.deepEqual(await exportWorkflowData(root), {
      format: "code-spec-workflow-data",
      version: 1,
      files: [
        { path: "specs/earlier.spec", content: earlier },
        { path: "specs/exported.spec", content: exported },
        { path: "workflow/plans/Roadmap.plan", content: plan },
        { path: "workflow/tasks/Build/P1.task", content: phase },
        { path: "workflow/tasks/Build/epic.task", content: epic },
      ],
    });
    assert.equal(
      await readFile(join(root, "workflow/spec.index"), "utf8"),
      "specs/earlier.spec\nspecs/exported.spec\n",
    );
  });
});

test("JSON export refuses a source snapshot changed during checked admission", async () => {
  await withRepository(async (root) => {
    const original = specSource("Snapshot", "export consistency");
    const changed = specSource("Snapshot", "changed concurrently");
    const path = join(root, "specs/snapshot.spec");
    await writeFile(path, original, "utf8");
    await writeFile(
      join(root, "workflow/spec.index"),
      "specs/snapshot.spec\n",
      "utf8",
    );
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
      /Repository source changed after preflight: specs\/snapshot\.spec/,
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
    await mkdir(join(sourceRoot, "workflow/plans"), { recursive: true });
    await mkdir(join(sourceRoot, "workflow/tasks/Build"), {
      recursive: true,
    });
    await writeFile(join(sourceRoot, "specs/first.spec"), first, "utf8");
    await writeFile(join(sourceRoot, "specs/second.spec"), second, "utf8");
    await writeFile(
      join(sourceRoot, "workflow/plans/Roadmap.plan"),
      plan,
      "utf8",
    );
    await writeFile(
      join(sourceRoot, "workflow/tasks/Build/epic.task"),
      epic,
      "utf8",
    );
    await writeFile(
      join(sourceRoot, "workflow/tasks/Build/P1.task"),
      phase,
      "utf8",
    );
    await writeFile(
      join(sourceRoot, "workflow/spec.index"),
      "specs/first.spec\nspecs/second.spec\n",
      "utf8",
    );
    const envelope = await exportWorkflowData(sourceRoot);

    await withRepository(async (targetRoot) => {
      await writeFile(join(targetRoot, "workflow/spec.index"), "", "utf8");
      const result = await importWorkflowData(targetRoot, envelope);

      assert.deepEqual(result.diagnostics, []);
      assert.equal(result.written, true);
      assert.deepEqual(await exportWorkflowData(targetRoot), envelope);
    });
  });
});

test("JSON import rolls back nested directories when a later install fails", async () => {
  await withRepository(async (root) => {
    await writeFile(join(root, "workflow/spec.index"), "", "utf8");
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
          { path: "workflow/plans/Roadmap.plan", content: plan },
          { path: "workflow/tasks/Build/epic.task", content: epic },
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
    assert.equal(await readFile(join(root, "workflow/spec.index"), "utf8"), "");
    assert.deepEqual(await readdir(root), ["specs", "workflow"]);
    assert.deepEqual(await readdir(join(root, "workflow")), ["spec.index"]);
  });
});

test("JSON import adds files and regenerates the sorted workflow/spec.index", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing");
    const imported = specSource("Imported");
    await writeFile(join(root, "specs/existing.spec"), existing, "utf8");
    await writeFile(
      join(root, "workflow/spec.index"),
      "specs/existing.spec\n",
      "utf8",
    );

    const result = await importWorkflowData(
      root,
      workflowData([{ path: "specs/imported.spec", content: imported }]),
    );

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, true);
    assert.equal(
      await readFile(join(root, "specs/imported.spec"), "utf8"),
      imported,
    );
    assert.equal(
      await readFile(join(root, "workflow/spec.index"), "utf8"),
      "specs/existing.spec\nspecs/imported.spec\n",
    );
  });
});

test("JSON import treats identical path and content as a no-op", async () => {
  await withRepository(async (root) => {
    const content = specSource("Existing");
    const index = "specs/existing.spec\n";
    await writeFile(join(root, "specs/existing.spec"), content, "utf8");
    await writeFile(join(root, "workflow/spec.index"), index, "utf8");

    const result = await importWorkflowData(
      root,
      workflowData([{ path: "specs/existing.spec", content }]),
    );

    assert.deepEqual(result.preview, []);
    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, false);
    assert.equal(
      await readFile(join(root, "workflow/spec.index"), "utf8"),
      index,
    );
  });
});

test("JSON import refuses existing and repeated path-content conflicts", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing", "original");
    const conflicting = specSource("Existing", "changed");
    const index = "specs/existing.spec\n";
    await writeFile(join(root, "specs/existing.spec"), existing, "utf8");
    await writeFile(join(root, "workflow/spec.index"), index, "utf8");

    const existingConflict = await importWorkflowData(
      root,
      workflowData([{ path: "specs/existing.spec", content: conflicting }]),
    );
    const repeatedPathConflict = await importWorkflowData(
      root,
      workflowData([
        { path: "specs/new.spec", content: specSource("New", "first") },
        { path: "specs/new.spec", content: specSource("New", "second") },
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
      await readFile(join(root, "specs/existing.spec"), "utf8"),
      existing,
    );
    assert.equal(
      await readFile(join(root, "workflow/spec.index"), "utf8"),
      index,
    );
    assert.deepEqual(await readdir(join(root, "specs")), ["existing.spec"]);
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
            return pathReads === 1 ? "specs/snapshot.spec" : "../outside.spec";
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
      await readFile(join(root, "specs/snapshot.spec"), "utf8"),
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
    const index = "specs/existing.spec\n";
    await writeFile(join(root, "specs/existing.spec"), existing, "utf8");
    await writeFile(join(root, "workflow/spec.index"), index, "utf8");

    const result = await importWorkflowData(
      root,
      workflowData([{ path: "specs/duplicate.spec", content: duplicate }]),
    );

    assert.ok(
      result.diagnostics.some(({ code }) => code === "DUPLICATE_SPEC_ID"),
    );
    assert.equal(result.written, false);
    assert.equal(
      await readFile(join(root, "specs/existing.spec"), "utf8"),
      existing,
    );
    assert.equal(
      await readFile(join(root, "workflow/spec.index"), "utf8"),
      index,
    );
    await assert.rejects(readFile(join(root, "specs/duplicate.spec"), "utf8"), {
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
    const index = "specs/existing.spec\n";
    await writeFile(join(root, "specs/existing.spec"), existing, "utf8");
    await writeFile(join(root, "workflow/spec.index"), index, "utf8");

    const result = await importWorkflowData(
      root,
      workflowData([{ path: "specs/dangling.spec", content: dangling }]),
    );

    assert.ok(
      result.diagnostics.some(
        ({ code }) => code === "UNRESOLVED_TASK_REFERENCE",
      ),
    );
    assert.equal(result.written, false);
    assert.equal(
      await readFile(join(root, "workflow/spec.index"), "utf8"),
      index,
    );
    await assert.rejects(readFile(join(root, "specs/dangling.spec"), "utf8"), {
      code: "ENOENT",
    });
  });
});

test("JSON import dry-run previews artifact and index without changing files", async () => {
  await withRepository(async (root) => {
    const content = specSource("Previewed", "dry run");
    await writeFile(join(root, "workflow/spec.index"), "", "utf8");

    const result = await importWorkflowData(
      root,
      workflowData([{ path: "specs/previewed.spec", content }]),
      { dryRun: true },
    );

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, false);
    assert.deepEqual(
      result.preview.map(({ path }) => path),
      ["specs/previewed.spec", "workflow/spec.index"],
    );
    assert.equal(await readFile(join(root, "workflow/spec.index"), "utf8"), "");
    await assert.rejects(readFile(join(root, "specs/previewed.spec"), "utf8"), {
      code: "ENOENT",
    });
  });
});

test("JSON import transaction failure rolls back every target", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing", "transaction rollback");
    const imported = specSource("Imported", "transaction rollback");
    const index = "specs/existing.spec\n";
    await writeFile(join(root, "specs/existing.spec"), existing, "utf8");
    await writeFile(join(root, "workflow/spec.index"), index, "utf8");
    let linkCalls = 0;

    await assert.rejects(
      importWorkflowData(
        root,
        workflowData([{ path: "specs/imported.spec", content: imported }]),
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

    assert.equal(linkCalls, 3);
    assert.equal(
      await readFile(join(root, "workflow/spec.index"), "utf8"),
      index,
    );
    assert.equal(
      await readFile(join(root, "specs/existing.spec"), "utf8"),
      existing,
    );
    assert.deepEqual(await readdir(root), ["specs", "workflow"]);
    assert.deepEqual(await readdir(join(root, "specs")), ["existing.spec"]);
  });
});

test("JSON import rejects reserved, unsafe, non-artifact, and malformed entries before writes", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing", "envelope guards");
    const index = "specs/existing.spec\n";
    await writeFile(join(root, "specs/existing.spec"), existing, "utf8");
    await writeFile(join(root, "workflow/spec.index"), index, "utf8");
    const invalidEnvelopes: readonly unknown[] = [
      workflowData([{ path: "workflow/spec.index", content: "bad\n" }]),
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
        files: [{ path: "specs/malformed.spec" }],
      },
    ];

    for (const envelope of invalidEnvelopes) {
      await assert.rejects(
        importWorkflowData(root, envelope as WorkflowDataEnvelope),
      );
      assert.equal(
        await readFile(join(root, "workflow/spec.index"), "utf8"),
        index,
      );
      assert.equal(
        await readFile(join(root, "specs/existing.spec"), "utf8"),
        existing,
      );
      assert.deepEqual(await readdir(join(root, "specs")), ["existing.spec"]);
    }
  });
});

test("JSON import refuses a source snapshot changed after coordinator admission", async () => {
  await withRepository(async (root) => {
    const existing = specSource("Existing", "import snapshot");
    const changed = specSource("Existing", "changed concurrently");
    const imported = specSource("Imported", "import snapshot");
    const path = join(root, "specs/existing.spec");
    const index = "specs/existing.spec\n";
    await writeFile(path, existing, "utf8");
    await writeFile(join(root, "workflow/spec.index"), index, "utf8");
    let changedAfterAdmission = false;

    await assert.rejects(
      importWorkflowData(
        root,
        workflowData([{ path: "specs/imported.spec", content: imported }]),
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
      /Repository source changed after preflight: specs\/existing\.spec/,
    );

    assert.equal(changedAfterAdmission, true);
    assert.equal(await readFile(path, "utf8"), changed);
    assert.equal(
      await readFile(join(root, "workflow/spec.index"), "utf8"),
      index,
    );
    await assert.rejects(readFile(join(root, "specs/imported.spec"), "utf8"), {
      code: "ENOENT",
    });
  });
});

test("JSON import creates one shared missing artifact directory in its transaction", async () => {
  await withRepository(async (root) => {
    await mkdir(join(root, "workflow/tasks"), { recursive: true });
    await writeFile(join(root, "workflow/spec.index"), "", "utf8");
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
        { path: "workflow/tasks/Build/epic.task", content: epic },
        { path: "workflow/tasks/Build/P1.task", content: phase },
      ]),
    );

    assert.deepEqual(result.diagnostics, []);
    assert.equal(result.written, true);
    assert.equal(
      await readFile(join(root, "workflow/tasks/Build/epic.task"), "utf8"),
      epic,
    );
    assert.equal(
      await readFile(join(root, "workflow/tasks/Build/P1.task"), "utf8"),
      phase,
    );
    assert.equal(await readFile(join(root, "workflow/spec.index"), "utf8"), "");
  });
});
