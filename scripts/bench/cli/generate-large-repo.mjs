#!/usr/bin/env node

import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

const GENERATOR_MARKER = "workflow-cli-large-repo-v1\n";
const EPIC_COUNT = 8;
const PHASES_PER_EPIC = 4;
const TASKS_PER_PHASE = 32;
const SPECS_PER_EPIC = 2;
const TOMBSTONE_ID = "T9999";
const LEGACY_SPEC_ID = "BenchLegacyRefs";
const LARGE_PLAN_ID = "BenchPlan";
const LARGE_PLAN_OUTCOME_COUNT = EPIC_COUNT * PHASES_PER_EPIC * TASKS_PER_PHASE;

function usage() {
  return "Usage: node scripts/bench/cli/generate-large-repo.mjs --root <absolute-temp-directory>";
}

function parseRoot(args) {
  let root;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== "--root")
      throw new Error(`Unknown argument: ${args[index]}`);
    if (root !== undefined) throw new Error("--root may be specified once.");
    const value = args[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error("--root requires a directory path.");
    root = value;
    index += 1;
  }
  if (!root) throw new Error(usage());
  if (!isAbsolute(root)) throw new Error("--root must be an absolute path.");
  return resolve(root);
}

function isWithin(parent, child) {
  const pathFromParent = relative(parent, child);
  return (
    pathFromParent !== "" &&
    pathFromParent !== ".." &&
    !pathFromParent.startsWith(`..${sep}`) &&
    !isAbsolute(pathFromParent)
  );
}

async function canonicalFuturePath(path) {
  let existing = path;
  const missingSegments = [];
  while (true) {
    try {
      await lstat(existing);
      const canonical = await realpath(existing);
      return resolve(canonical, ...missingSegments.reverse());
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ENOENT"
      ) {
        throw error;
      }
      const parent = dirname(existing);
      if (parent === existing)
        throw new Error(`Cannot find an existing parent for --root: ${path}`);
      missingSegments.push(basename(existing));
      existing = parent;
    }
  }
}

async function assertSafeRoot(root) {
  if (root === dirname(root))
    throw new Error("Refusing to replace a filesystem root.");

  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const canonicalRepoRoot = await realpath(repoRoot);
  const canonicalRoot = await canonicalFuturePath(root);
  const home = await realpath(homedir());
  const tempRoots = new Set();
  for (const candidate of [tmpdir(), "/tmp"]) {
    try {
      tempRoots.add(await realpath(candidate));
    } catch {
      // Ignore unavailable conventional temporary roots.
    }
  }

  if (![...tempRoots].some((tempRoot) => isWithin(tempRoot, canonicalRoot))) {
    throw new Error(
      "--root must be a child directory of the system temporary directory.",
    );
  }
  if (
    canonicalRoot === canonicalRepoRoot ||
    isWithin(canonicalRepoRoot, canonicalRoot) ||
    isWithin(canonicalRoot, canonicalRepoRoot)
  ) {
    throw new Error(
      "Refusing to create or replace a path inside, above, or at the repository root.",
    );
  }
  if (
    canonicalRoot === home ||
    isWithin(home, canonicalRoot) ||
    isWithin(canonicalRoot, home)
  ) {
    throw new Error(
      "Refusing to create or replace a path inside, above, or at the home directory.",
    );
  }

  let existing = false;
  try {
    const details = await lstat(root);
    if (details.isSymbolicLink() || !details.isDirectory()) {
      throw new Error(
        "--root must be a real directory, not a symlink or file.",
      );
    }
    existing = true;
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    ) {
      throw error;
    }
  }

  if (existing) {
    const benchmarkDirectory = resolve(root, ".workflow-benchmark");
    const markerPath = resolve(benchmarkDirectory, "generated-by.txt");
    let markerMatches = false;
    try {
      const markerDetails = await lstat(markerPath);
      if (markerDetails.isFile() && !markerDetails.isSymbolicLink()) {
        markerMatches =
          (await readFile(markerPath, "utf8")) === GENERATOR_MARKER;
      }
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ENOENT"
      ) {
        throw error;
      }
    }
    const entries = await readdir(root);
    if (entries.length > 0 && !markerMatches) {
      throw new Error(
        "Refusing to replace a non-empty directory without this generator's marker.",
      );
    }
  }

  return { canonicalRoot, existing };
}

function linesIn(text) {
  return text.endsWith("\n")
    ? text.split("\n").length - 1
    : text.split("\n").length;
}

function pad(value, width = 3) {
  return String(value).padStart(width, "0");
}

function planId(epicIndex) {
  return `BenchPlan${pad(epicIndex)}`;
}

function epicId(epicIndex) {
  return `BenchEpic${pad(epicIndex)}`;
}

function taskId(taskIndex) {
  return `T${String(taskIndex).padStart(4, "0")}`;
}

function buildPlan(epicIndex) {
  const id = planId(epicIndex);
  const lines = [
    `plan ${id}`,
    `title   CLI benchmark plan ${pad(epicIndex)}`,
    "status  active",
    "goal",
    "    Provide deterministic, valid repository records for repeatable CLI measurements.",
    "    Keep all source content and relationships stable across generator runs.",
    "",
    "outcomes",
  ];
  for (let objectIndex = 1; objectIndex <= 4; objectIndex += 1) {
    lines.push(
      `    O${objectIndex}  Benchmark outcome ${objectIndex} for epic ${pad(epicIndex)}`,
      "        Repository records remain addressable through stable logical IDs.",
    );
  }
  lines.push("", "decisions");
  for (let objectIndex = 1; objectIndex <= 4; objectIndex += 1) {
    lines.push(
      `    D${objectIndex}  Deterministic fixture decision ${objectIndex}`,
      "        Use fixed identifiers, field values, and source prose.",
    );
  }
  lines.push("", "constraints");
  for (let objectIndex = 1; objectIndex <= 2; objectIndex += 1) {
    lines.push(
      `    C${objectIndex}  Fixture constraint ${objectIndex}`,
      "        Every repository reference resolves to an admitted target.",
    );
  }
  return `${lines.join("\n")}\n`;
}

function buildLargePlan() {
  const lines = [
    `plan ${LARGE_PLAN_ID}`,
    "title   High fanout CLI benchmark plan",
    "status  active",
    "goal",
    "    Provide a large stable outcome index for task reference validation.",
    "    Each regular task resolves one distinct outcome in this plan.",
    "",
    "outcomes",
  ];
  for (
    let outcomeIndex = 1;
    outcomeIndex <= LARGE_PLAN_OUTCOME_COUNT;
    outcomeIndex += 1
  ) {
    lines.push(
      `    O${outcomeIndex}  Stable benchmark outcome ${pad(outcomeIndex, 4)}`,
      `        Task ${pad(outcomeIndex, 4)} points to this admitted outcome.`,
    );
  }
  lines.push(
    "",
    "decisions",
    "    D1  Resolve every task outcome against one large Plan.",
    "        Keep the outcome IDs fixed and consecutive.",
    "",
  );
  return lines.join("\n");
}

function buildEpic(epicIndex) {
  const id = epicId(epicIndex);
  return [
    `epic         ${id}`,
    `title        CLI benchmark epic ${pad(epicIndex)}`,
    "status       active",
    `derives_from [@plan.${planId(epicIndex)}.O1]`,
    "description",
    `    Generated Epic ${pad(epicIndex)} groups deterministic benchmark tasks.`,
    "    Its plan relationship is intentionally valid and stable.",
    "",
  ].join("\n");
}

function taskStatus(epicIndex, index) {
  if (index === 1) return "done";
  if (index === 2 || index === 3) return "open";
  if ((index + epicIndex) % 19 === 0) return "review";
  if ((index + epicIndex) % 13 === 0) return "in_progress";
  if ((index + epicIndex) % 7 === 0) return "done";
  return "open";
}

function buildTask(epicIndex, taskIndex, referenceCounter) {
  const id = taskId(taskIndex);
  const plan = planId(epicIndex);
  const globalTaskIndex =
    epicIndex * PHASES_PER_EPIC * TASKS_PER_PHASE + taskIndex;
  const outcomeId = `O${globalTaskIndex}`;
  const references = [];
  const lines = [
    `    ${id}`,
    `        title        Benchmark task ${pad(taskIndex, 4)} for epic ${pad(epicIndex)}`,
    `        status       ${taskStatus(epicIndex, taskIndex)}`,
    `        priority     ${["low", "medium", "high", "max"][taskIndex % 4]}`,
  ];

  if (taskIndex > 1) {
    const target = `@task.${epicId(epicIndex)}.${taskId(1)}`;
    lines.push(`        parent       [${target}]`);
    references.push(target);
  }
  if (taskIndex > 3 && taskIndex % 11 === 0) {
    const target = `@task.${epicId(epicIndex)}.${taskId(2)}`;
    lines.push(`        blocked_by   [${target}]`);
    references.push(target);
  }
  lines.push(
    `        derives_from [@plan.${plan}.D1]`,
    `        satisfies    [@plan.${LARGE_PLAN_ID}.${outcomeId}]`,
    `        work_type    ${taskIndex % 2 === 0 ? "implementation" : "documentation"}`,
    `        assignee     team${pad(epicIndex)}`,
    "        labels       [benchmark, generated, deterministic]",
    "        description",
    `            Process generated record ${pad(taskIndex, 4)} in the stable fixture sequence.`,
    "            Preserve the source fields and all resolved relationship targets.",
    "            The repeated prose creates realistic line volume for parser checks.",
    "            Generator output uses no clock, random source, or environment data.",
    "            File placement remains determined by Epic and phase identifiers.",
    "            Benchmark runs can compare results against the same content bytes.",
    "        acceptance",
    "            The task parses with one title, status, and priority.",
    "            Every declared reference resolves within the generated repository.",
    "            Re-running the generator produces identical artifact content.",
    "",
  );
  references.push(`@plan.${plan}.D1`, `@plan.${LARGE_PLAN_ID}.${outcomeId}`);
  referenceCounter.value += references.length;
  return lines.join("\n");
}

function buildPhase(epicIndex, phaseIndex, referenceCounter) {
  const phaseNumber = phaseIndex + 1;
  const phaseId = `P${phaseNumber}`;
  const firstTaskIndex = phaseIndex * TASKS_PER_PHASE + 1;
  const lines = [
    `phase ${phaseId}`,
    `title CLI benchmark phase ${phaseNumber} for epic ${pad(epicIndex)}`,
    "tasks",
  ];
  for (let localIndex = 0; localIndex < TASKS_PER_PHASE; localIndex += 1) {
    lines.push(
      buildTask(epicIndex, firstTaskIndex + localIndex, referenceCounter),
    );
  }
  if (epicIndex === EPIC_COUNT - 1 && phaseIndex === PHASES_PER_EPIC - 1) {
    lines.push(
      `    ${TOMBSTONE_ID}`,
      "        title        Cleanup eligible benchmark tombstone",
      "        status       tombstone",
      "        priority     low",
      "        deleted_at   2026-09-28T00:00:00Z",
      "        deletion_reason",
      "            This isolated record is retained for cleanup benchmarks.",
      "            No task, Epic, or Spec points to this tombstone.",
      "        cleanup_when_unreferenced true",
      "",
    );
  }
  return `${lines.join("\n")}\n`;
}

function buildSpec(epicIndex, specOrdinal) {
  const id = `BenchSpec${pad(epicIndex)}${String.fromCharCode(65 + specOrdinal)}`;
  const lines = [
    `spec ${id}`,
    "status       proposed",
    "basis        generated CLI benchmark fixture",
    `location     generated/specs/${id}.ts`,
    `derives_from [@plan.${planId(epicIndex)}.O1, @task.${epicId(epicIndex)}.${taskId(2)}]`,
    "",
    "requirements",
    "    R1  Stable generated identity",
    "        source  The benchmark reads repository artifacts through stable IDs.",
    "        must    The generated spec keeps one deterministic file path and ID.",
    "    R2  Resolved repository provenance",
    "        source  The generated spec records its Plan and task provenance.",
    "        must    Both provenance references resolve during repository checking.",
    "",
    `owner ${id}Owner`,
    "    lifetime one repository check over the generated fixture",
    "    state     spec ID, source path, and admitted provenance targets",
    "    invariants",
    "        I1  Stable identity and provenance remain explicit [@R1, @R2]",
    "",
    "coverage",
    "    @R1   enforced_by [@I1]   proven_by [@T1]",
    "    @R2   enforced_by [@I1]   proven_by [@T1]",
    "",
    "tests",
    "    T1  The generated spec preserves both provenance links.",
    "",
  ];
  return `${lines.join("\n")}\n`;
}

function buildLegacySpec(epicIndex) {
  const id = LEGACY_SPEC_ID;
  return (
    [
      `spec ${id}`,
      "status       proposed",
      "basis        qualified same-file migration candidate",
      `location     generated/specs/${id}.ts`,
      `derives_from [@plan.${planId(epicIndex)}.O1, @task.${epicId(epicIndex)}.${taskId(2)}]`,
      "",
      "requirements",
      "    R1  Source identity is stable",
      "        source  The repository addresses this candidate through its stable Spec ID.",
      "        must    Repository references identify this spec by stable ID.",
      "    R2  Local citations can be migrated",
      "        source  A same-file reference can use its concise local form.",
      "        must    The qualified same-file reference resolves to R1.",
      `        supersedes [@spec.${id}.R1]`,
      "",
      "owner LegacyReferenceOwner",
      "    invariants",
      "        I1  Local requirements remain addressable [@R1, @R2]",
      "",
      "coverage",
      "    @R1   enforced_by [@I1]   proven_by [@T1]",
      "    @R2   enforced_by [@I1]   proven_by [@T1]",
      "",
      "tests",
      "    T1  Same-file references can be rewritten without changing their target.",
      "",
    ].join("\n") + "\n"
  );
}

function target(path, id) {
  return { path, id };
}

async function writeGeneratedFile(root, relativePath, content) {
  const absolutePath = resolve(root, ...relativePath.split("/"));
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, content, "utf8");
  return content;
}

async function generate(root) {
  const safety = await assertSafeRoot(root);
  if (safety.existing) await rm(root, { recursive: true, force: true });
  await mkdir(root, { recursive: true });
  await writeGeneratedFile(
    root,
    ".workflow-benchmark/generated-by.txt",
    GENERATOR_MARKER,
  );

  let artifactFiles = 0;
  let artifactLines = 0;
  const referenceCounter = { value: 0 };
  const specPaths = [];
  const targetPaths = {
    plan: `wiki/plans/${LARGE_PLAN_ID}.plan`,
    epic: `wiki/tasks/${epicId(0)}/epic.task`,
    phase: `wiki/tasks/${epicId(0)}/P1.task`,
    task: `wiki/tasks/${epicId(0)}/P1.task`,
    tombstone: `wiki/tasks/${epicId(EPIC_COUNT - 1)}/P${PHASES_PER_EPIC}.task`,
    spec: `specs/BenchSpec000A.spec`,
    linkedTask: `wiki/tasks/${epicId(0)}/P1.task`,
    legacyReferenceCandidate: `specs/${LEGACY_SPEC_ID}.spec`,
  };

  async function writeArtifact(path, content) {
    await writeGeneratedFile(root, path, content);
    artifactFiles += 1;
    artifactLines += linesIn(content);
  }

  for (let epicIndex = 0; epicIndex < EPIC_COUNT; epicIndex += 1) {
    await writeArtifact(
      `wiki/plans/${planId(epicIndex)}.plan`,
      buildPlan(epicIndex),
    );
    await writeArtifact(
      `wiki/tasks/${epicId(epicIndex)}/epic.task`,
      buildEpic(epicIndex),
    );
    referenceCounter.value += 1;
    for (let phaseIndex = 0; phaseIndex < PHASES_PER_EPIC; phaseIndex += 1) {
      await writeArtifact(
        `wiki/tasks/${epicId(epicIndex)}/P${phaseIndex + 1}.task`,
        buildPhase(epicIndex, phaseIndex, referenceCounter),
      );
    }
    for (let specOrdinal = 0; specOrdinal < SPECS_PER_EPIC; specOrdinal += 1) {
      const specId = `BenchSpec${pad(epicIndex)}${String.fromCharCode(65 + specOrdinal)}`;
      const path = `specs/${specId}.spec`;
      await writeArtifact(path, buildSpec(epicIndex, specOrdinal));
      specPaths.push(path);
      referenceCounter.value += 10;
    }
  }

  await writeArtifact(`wiki/plans/${LARGE_PLAN_ID}.plan`, buildLargePlan());

  const legacyPath = targetPaths.legacyReferenceCandidate;
  await writeArtifact(legacyPath, buildLegacySpec(0));
  specPaths.push(legacyPath);
  referenceCounter.value += 11;

  const targets = {
    plan: target(targetPaths.plan, LARGE_PLAN_ID),
    epic: target(targetPaths.epic, epicId(0)),
    phase: target(targetPaths.phase, "P1"),
    task: target(targetPaths.task, taskId(3)),
    tombstone: target(targetPaths.tombstone, TOMBSTONE_ID),
    spec: target(targetPaths.spec, "BenchSpec000A"),
    linkedTask: target(targetPaths.linkedTask, taskId(2)),
    legacyReferenceCandidate: target(legacyPath, LEGACY_SPEC_ID),
  };
  const regularTaskCount = EPIC_COUNT * PHASES_PER_EPIC * TASKS_PER_PHASE;
  const counts = {
    files: artifactFiles + 3,
    artifactFiles,
    lines: 0,
    references: referenceCounter.value,
    plans: EPIC_COUNT + 1,
    epics: EPIC_COUNT,
    phases: EPIC_COUNT * PHASES_PER_EPIC,
    tasks: regularTaskCount + 1,
    regularTasks: regularTaskCount,
    specs: specPaths.length,
    tombstones: 1,
    outcomesInLargePlan: LARGE_PLAN_OUTCOME_COUNT,
  };
  const operations = {
    check: { argv: ["check", "--json"] },
    queryList: { argv: ["query", "list", "task", "--json"] },
    queryShow: {
      argv: ["query", "show", `@task.${epicId(0)}.${taskId(2)}`, "--json"],
      target: "linkedTask",
    },
    queryNext: { argv: ["query", "next", "--json"] },
    cleanupDryRun: {
      argv: ["repair", "cleanup", "--dry-run", "--json"],
      target: "tombstone",
    },
    migration: {
      argv: ["repair", "migrate", "spec-refs", "--dry-run", "--json"],
      target: "legacyReferenceCandidate",
    },
    linkAdd: {
      action: "add",
      source: "linkedTask",
      target: "task",
      type: "blocked-by",
    },
    linkRemove: {
      action: "remove",
      source: "linkedTask",
      target: "task",
      type: "blocked-by",
    },
  };
  const manifest = {
    version: 1,
    fixture: "large-valid-cli-repository",
    counts,
    targets,
    operations,
    unavailable: {},
  };

  await writeGeneratedFile(root, ".workflow-benchmark/manifest.json", "");
  const markerLines = 1;
  const manifestPath = resolve(root, ".workflow-benchmark/manifest.json");
  let manifestText = "";
  for (let iteration = 0; iteration < 4; iteration += 1) {
    manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    counts.lines = artifactLines + markerLines + linesIn(manifestText);
    const updated = `${JSON.stringify(manifest, null, 2)}\n`;
    if (updated === manifestText) break;
    manifestText = updated;
  }
  await writeFile(manifestPath, manifestText, "utf8");

  const summary = {
    root,
    counts,
    manifest: ".workflow-benchmark/manifest.json",
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

try {
  await generate(parseRoot(process.argv.slice(2)));
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 2;
}
