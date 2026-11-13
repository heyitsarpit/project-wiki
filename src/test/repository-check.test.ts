import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
} from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  checkRepository,
  checkRepositoryWithDiscovery,
} from "../repository-check.js";
import { cmd } from "../workflow-cli/program.js";

const validSpecFixture = new URL(
  "../../test/fixtures/expected/actor-lifecycle.spec",
  import.meta.url,
);

async function temporaryRepository(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-repository-check-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeRepositoryFile(
  root: string,
  path: string,
  contents: string,
): Promise<void> {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, contents, "utf8");
}

async function writeInvalidTaskArtifacts(root: string): Promise<void> {
  const taskDirectory = join(root, "workflow", "tasks", "Example");
  await mkdir(taskDirectory, { recursive: true });
  await writeFile(
    join(taskDirectory, "epic.task"),
    "epic Example\n    title Example\n    status active\n",
    "utf8",
  );
  await writeFile(
    join(taskDirectory, "P1.task"),
    [
      "phase P1",
      "    title First phase",
      "    tasks",
      "        T1",
      "            title First task",
      "            status open",
      "            priority high",
      "            UNKNOWN value",
      "            derives_from [@plan.Missing.O1]",
      "",
    ].join("\n"),
    "utf8",
  );
}

async function snapshotFiles(root: string): Promise<Record<string, string>> {
  const snapshot: Record<string, string> = {};
  async function visit(directory: string, prefix = ""): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    for (const entry of entries) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolutePath, path);
      else if (entry.isFile())
        snapshot[path] = await readFile(absolutePath, "utf8");
      else if (entry.isSymbolicLink())
        snapshot[path] = `symlink:${await readlink(absolutePath)}`;
    }
  }
  await visit(root);
  return snapshot;
}

test("checkRepository aggregates missing-index, duplicate-ID, artifact, and graph diagnostics in stable order without writing", async (t) => {
  const root = await temporaryRepository(t);
  const spec = await readFile(validSpecFixture, "utf8");
  await writeRepositoryFile(root, "specs/a/Shared.spec", spec);
  await writeRepositoryFile(root, "specs/z/Shared.spec", spec);
  await writeInvalidTaskArtifacts(root);
  const before = await snapshotFiles(root);

  const result = await checkRepository(root);

  assert.deepEqual(result, {
    ok: false,
    diagnostics: [
      {
        filePath: "workflow/spec.index",
        line: 1,
        code: "SPEC_INDEX_MISSING",
        message: `workflow/spec.index is missing; run ${cmd("index")}.`,
      },
      {
        filePath: "specs/z/Shared.spec",
        line: 1,
        code: "DUPLICATE_SPEC_ID",
        message:
          "Spec ID ActorLeaseDisposal is already declared in specs/a/Shared.spec.",
      },
      {
        filePath: "workflow/tasks/Example/P1.task",
        line: 8,
        code: "UNKNOWN_TASK_FIELD",
        message: "Unrecognized task field: UNKNOWN.",
        start: 131,
        end: 156,
      },
      {
        filePath: "workflow/tasks/Example/P1.task",
        line: 9,
        code: "UNRESOLVED_PLAN_REFERENCE",
        message: "Plan reference @plan.Missing.O1 does not resolve.",
      },
    ].sort((a, b) => a.filePath.localeCompare(b.filePath)),
  });
  assert.deepEqual(
    await snapshotFiles(root),
    before,
    "checking leaves every repository byte unchanged",
  );
});

test("repository check admits each artifact through one retained codec analysis", async (t) => {
  const root = await temporaryRepository(t);
  await writeRepositoryFile(
    root,
    "specs/Actor.spec",
    await readFile(validSpecFixture, "utf8"),
  );
  await writeRepositoryFile(
    root,
    "workflow/plans/Roadmap.plan",
    "plan Roadmap\n    title Roadmap\n    goal\n        Rebuild workflow\n",
  );
  await writeRepositoryFile(
    root,
    "workflow/tasks/Build/epic.task",
    "epic Build\n    title Build\n    status active\n",
  );
  await writeRepositoryFile(
    root,
    "workflow/tasks/Build/P1.task",
    "phase P1\n    title Foundation\n    tasks\n",
  );
  await writeRepositoryFile(root, "workflow/spec.index", "specs/Actor.spec\n");

  const layoutParses = new Map<string, number>();
  const schemaDecodes = new Map<string, number>();
  const formatCalls: string[] = [];
  const checked = await checkRepositoryWithDiscovery(root, {
    onLayoutParse: (kind) =>
      layoutParses.set(kind, (layoutParses.get(kind) ?? 0) + 1),
    onSchemaDecode: (kind) =>
      schemaDecodes.set(kind, (schemaDecodes.get(kind) ?? 0) + 1),
    onFormat: (kind) => formatCalls.push(kind),
  });

  const expected = new Map([
    ["spec", 1],
    ["plan", 1],
    ["epic", 1],
    ["phase-tasks", 1],
  ]);
  assert.deepEqual(layoutParses, expected);
  assert.deepEqual(schemaDecodes, expected);
  assert.deepEqual(formatCalls, []);
  assert.equal(
    checked.result.ok,
    true,
    JSON.stringify(checked.result.diagnostics),
  );
});

test("repository check diagnostics retain Spec and workflow source spans", async (t) => {
  const root = await temporaryRepository(t);
  const validSpec = await readFile(validSpecFixture, "utf8");
  const specLine = "unexpectedRoot retained source range";
  const specSource = `${validSpec}${specLine}\n`;
  const phaseLines = [
    "phase P1",
    "    title Foundation",
    "    tasks",
    "        T1",
    "            title Broken admission",
    "            status open",
    "            priority high",
    "            UNKNOWN retained source range",
    "",
  ];
  const phaseSource = phaseLines.join("\n");
  await writeRepositoryFile(root, "specs/Actor.spec", specSource);
  await writeRepositoryFile(root, "workflow/spec.index", "specs/Actor.spec\n");
  await writeRepositoryFile(
    root,
    "workflow/tasks/Build/epic.task",
    "epic Build\n    title Build\n    status active\n",
  );
  await writeRepositoryFile(root, "workflow/tasks/Build/P1.task", phaseSource);

  const result = await checkRepository(root);
  const specDiagnostic = result.diagnostics.find(
    ({ code }) => code === "UNKNOWN_TOP_LEVEL",
  );
  const phaseDiagnostic = result.diagnostics.find(
    ({ code }) => code === "UNKNOWN_TASK_FIELD",
  );
  assert.ok(specDiagnostic);
  assert.ok(phaseDiagnostic);

  const specStart = specSource.indexOf(specLine);
  assert.equal(specDiagnostic.filePath, "specs/Actor.spec");
  assert.equal(
    specDiagnostic.line,
    specSource.slice(0, specStart).split("\n").length,
  );
  assert.equal(Reflect.get(specDiagnostic, "start"), specStart);
  assert.equal(Reflect.get(specDiagnostic, "end"), specStart + specLine.length);
  assert.equal(
    specSource.slice(
      Reflect.get(specDiagnostic, "start") as number,
      Reflect.get(specDiagnostic, "end") as number,
    ),
    specLine,
  );

  const phaseLine = "            UNKNOWN retained source range";
  const phaseStart = phaseSource.indexOf(phaseLine);
  assert.equal(phaseDiagnostic.filePath, "workflow/tasks/Build/P1.task");
  assert.equal(
    phaseDiagnostic.line,
    phaseSource.slice(0, phaseStart).split("\n").length,
  );
  assert.equal(Reflect.get(phaseDiagnostic, "start"), phaseStart);
  assert.equal(
    Reflect.get(phaseDiagnostic, "end"),
    phaseStart + phaseLine.length,
  );
  assert.equal(
    phaseSource.slice(
      Reflect.get(phaseDiagnostic, "start") as number,
      Reflect.get(phaseDiagnostic, "end") as number,
    ),
    phaseLine,
  );
});

test("cross-artifact provenance resolves qualified Plan verification targets", async (t) => {
  const root = await temporaryRepository(t);
  await writeRepositoryFile(
    root,
    "workflow/plans/Roadmap.plan",
    "plan Roadmap\n    title Roadmap\n    goal\n        Keep evidence addressable.\n" +
      "    verification\n        V1 Confirm provenance references resolve.\n",
  );
  await writeRepositoryFile(
    root,
    "workflow/tasks/Build/epic.task",
    "epic Build\n    title Build\n    status active\n",
  );
  await writeRepositoryFile(
    root,
    "workflow/tasks/Build/P1.task",
    "phase P1\n    title Foundation\n    tasks\n        T1\n" +
      "            title Trace verification\n            status open\n" +
      "            priority high\n            derives_from [@plan.Roadmap.V1]\n",
  );
  await writeRepositoryFile(
    root,
    "specs/Trace.spec",
    "spec Trace\nstatus proposed\nbasis fixture\nlocation tests\n" +
      "derives_from [@plan.Roadmap.V1]\n",
  );
  await writeRepositoryFile(root, "workflow/spec.index", "specs/Trace.spec\n");

  const result = await checkRepository(root);

  assert.deepEqual(result, { ok: true, diagnostics: [] });
});

test("repository validation rejects missing Plan verification targets", async (t) => {
  const root = await temporaryRepository(t);
  await writeRepositoryFile(
    root,
    "workflow/plans/Roadmap.plan",
    "plan Roadmap\n    title Roadmap\n    goal\n        Keep evidence addressable.\n" +
      "    verification\n        V1 Confirm provenance references resolve.\n",
  );
  await writeRepositoryFile(
    root,
    "workflow/tasks/Build/epic.task",
    "epic Build\n    title Build\n    status active\n",
  );
  await writeRepositoryFile(
    root,
    "workflow/tasks/Build/P1.task",
    "phase P1\n    title Foundation\n    tasks\n        T1\n" +
      "            title Trace verification\n            status open\n" +
      "            priority high\n            derives_from [@plan.Roadmap.V2]\n",
  );
  await writeRepositoryFile(root, "workflow/spec.index", "");

  const result = await checkRepository(root);

  assert.deepEqual(
    result.diagnostics.map(({ code, filePath, line, message }) => ({
      code,
      filePath,
      line,
      message,
    })),
    [
      {
        code: "UNRESOLVED_PLAN_OBJECT_REFERENCE",
        filePath: "workflow/tasks/Build/P1.task",
        line: 8,
        message: "Plan object reference @plan.Roadmap.V2 does not resolve.",
      },
    ],
  );
});

test("satisfies rejects Plan verification targets", async (t) => {
  const root = await temporaryRepository(t);
  await writeRepositoryFile(
    root,
    "workflow/plans/Roadmap.plan",
    "plan Roadmap\n    title Roadmap\n    goal\n        Keep evidence addressable.\n" +
      "    verification\n        V1 Confirm provenance references resolve.\n",
  );
  await writeRepositoryFile(
    root,
    "workflow/tasks/Build/epic.task",
    "epic Build\n    title Build\n    status active\n",
  );
  await writeRepositoryFile(
    root,
    "workflow/tasks/Build/P1.task",
    "phase P1\n    title Foundation\n    tasks\n        T1\n" +
      "            title Trace verification\n            status open\n" +
      "            priority high\n            satisfies [@plan.Roadmap.V1]\n",
  );

  const result = await checkRepository(root);

  assert.ok(
    result.diagnostics.some(
      ({ code, filePath, line }) =>
        code === "INVALID_PLAN_REFERENCE" &&
        filePath === "workflow/tasks/Build/P1.task" &&
        line === 8,
    ),
    JSON.stringify(result.diagnostics),
  );
});

test("checkRepository diagnoses a stale index from discovered file paths", async (t) => {
  const root = await temporaryRepository(t);
  const spec = await readFile(validSpecFixture, "utf8");
  await writeRepositoryFile(root, "specs/Actor.spec", spec);
  await writeRepositoryFile(root, "workflow/spec.index", "specs/Other.spec\n");

  const result = await checkRepository(root);

  assert.deepEqual(result, {
    ok: false,
    diagnostics: [
      {
        filePath: "workflow/spec.index",
        line: 1,
        code: "SPEC_INDEX_STALE",
        message: `workflow/spec.index does not match discovered .spec paths; run ${cmd("index")}.`,
      },
    ],
  });
});

test("checkRepository rejects a non-regular workflow/spec.index", async (t) => {
  const root = await temporaryRepository(t);
  await mkdir(join(root, "workflow/spec.index"), { recursive: true });

  const result = await checkRepository(root);

  assert.deepEqual(result, {
    ok: false,
    diagnostics: [
      {
        filePath: "workflow/spec.index",
        line: 1,
        code: "SPEC_INDEX_NOT_REGULAR",
        message: "workflow/spec.index must be a regular file.",
      },
    ],
  });
});

test("checkRepository rejects a symbolic-link workflow/spec.index", async (t) => {
  const root = await temporaryRepository(t);
  await writeRepositoryFile(root, "target.index", "\n");
  await mkdir(join(root, "workflow"), { recursive: true });
  await symlink(join(root, "target.index"), join(root, "workflow/spec.index"));

  const result = await checkRepository(root);

  assert.deepEqual(result, {
    ok: false,
    diagnostics: [
      {
        filePath: "workflow/spec.index",
        line: 1,
        code: "SPEC_INDEX_NOT_REGULAR",
        message: "workflow/spec.index must be a regular file.",
      },
    ],
  });
});

test("checkRepository reports only the duplicate identity when the index matches", async (t) => {
  const root = await temporaryRepository(t);
  const spec = await readFile(validSpecFixture, "utf8");
  await writeRepositoryFile(root, "specs/a/Shared.spec", spec);
  await writeRepositoryFile(root, "specs/z/Shared.spec", spec);
  await writeRepositoryFile(
    root,
    "workflow/spec.index",
    "specs/a/Shared.spec\nspecs/z/Shared.spec\n",
  );

  const result = await checkRepository(root);

  assert.deepEqual(result, {
    ok: false,
    diagnostics: [
      {
        filePath: "specs/z/Shared.spec",
        line: 1,
        code: "DUPLICATE_SPEC_ID",
        message:
          "Spec ID ActorLeaseDisposal is already declared in specs/a/Shared.spec.",
      },
    ],
  });
});

test("checkRepository reports an unresolved artifact graph reference", async (t) => {
  const root = await temporaryRepository(t);
  await writeInvalidTaskArtifacts(root);
  await writeRepositoryFile(root, "workflow/spec.index", "");

  const result = await checkRepository(root);

  assert.deepEqual(result, {
    ok: false,
    diagnostics: [
      {
        filePath: "workflow/tasks/Example/P1.task",
        line: 8,
        code: "UNKNOWN_TASK_FIELD",
        message: "Unrecognized task field: UNKNOWN.",
        start: 131,
        end: 156,
      },
      {
        filePath: "workflow/tasks/Example/P1.task",
        line: 9,
        code: "UNRESOLVED_PLAN_REFERENCE",
        message: "Plan reference @plan.Missing.O1 does not resolve.",
      },
    ],
  });
});

test("repository check skips a nested directory that is its own repository", async (t) => {
  const root = await temporaryRepository(t);
  await writeRepositoryFile(root, "workflow/spec.index", "");
  const nested = join(root, "examples", "inner");
  await writeRepositoryFile(nested, "workflow/spec.index", "");
  await writeInvalidTaskArtifacts(nested);

  const outer = await checkRepository(root);
  const inner = await checkRepository(nested);

  assert.deepEqual(outer, { ok: true, diagnostics: [] });
  assert.equal(inner.ok, false);
  assert.ok(
    inner.diagnostics.some(({ filePath }) =>
      filePath.startsWith("workflow/tasks/Example/"),
    ),
  );
});
