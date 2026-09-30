#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = path.resolve(path.dirname(scriptPath), "../..");
const outputRoot = path.join(
  repositoryRoot,
  "benchmarks/cli/targeted-format-reuse-2026-09-30",
);
const rawRoot = path.join(outputRoot, "raw-runs");
const fixtureRoot = "/private/tmp/workflow-cli-cumulative-fixture-20260930";
const measureScript = path.join(
  repositoryRoot,
  "scripts/bench/cli/measure-workflow-cli-cumulative.mjs",
);
const targetPath = "specs/BenchSpec000A.spec";
const routeId = "repair-format-write-targeted";
const triadCount = 20;
const warmupsPerVariant = 1;
const baselineP50Ms = 2843.79;
const parentP95LimitMs = 306.659;
const candidateP50LimitMs = baselineP50Ms / 10;
const variants = {
  baseline: {
    commit: "28c6ebe931e8de9af7f4083161183dcee3cb3690",
    cli: "/private/tmp/spec-cumulative-20260930-baseline/dist/workflow-cli/workflow-cli.mjs",
    bundleRoot:
      "/private/tmp/spec-cumulative-20260930-baseline/dist/workflow-cli",
    legacyCli: "/private/tmp/spec-cumulative-20260930-baseline/dist/cli.js",
  },
  parent: {
    commit: "ce549c925bfa50658d8dea605ec7b77fb8a42922",
    worktree: "/Users/arpit/.codex/worktrees/target-format-parent/spec",
    cli: "/Users/arpit/.codex/worktrees/target-format-parent/spec/dist/workflow-cli/workflow-cli-bootstrap.mjs",
    bundleRoot:
      "/Users/arpit/.codex/worktrees/target-format-parent/spec/dist/workflow-cli",
    legacyCli:
      "/Users/arpit/.codex/worktrees/target-format-parent/spec/dist/cli.js",
  },
  candidate: {
    commit: "ce549c925bfa50658d8dea605ec7b77fb8a42922",
    worktree: "/Users/arpit/.codex/worktrees/targeted-format-reuse/spec",
    cli: "/Users/arpit/.codex/worktrees/targeted-format-reuse/spec/dist/workflow-cli/workflow-cli-bootstrap.mjs",
    bundleRoot:
      "/Users/arpit/.codex/worktrees/targeted-format-reuse/spec/dist/workflow-cli",
    legacyCli:
      "/Users/arpit/.codex/worktrees/targeted-format-reuse/spec/dist/cli.js",
  },
};
const sourceFiles = [
  "src/workflow-cli/repair-format.ts",
  "src/test/workflow-repair-format.test.ts",
];
const orders = [
  ["baseline", "parent", "candidate"],
  ["parent", "candidate", "baseline"],
  ["candidate", "baseline", "parent"],
  ["baseline", "candidate", "parent"],
  ["candidate", "parent", "baseline"],
  ["parent", "baseline", "candidate"],
];

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function istTimestamp(date) {
  const shifted = new Date(date.getTime() + 330 * 60_000)
    .toISOString()
    .slice(0, 19);
  return `${shifted} IST (+05:30)`;
}

function git(worktree, ...args) {
  const result = spawnSync("git", ["-C", worktree, ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

async function inventory(root) {
  const files = [];
  async function walk(directory, relative = "") {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(absolute, name);
      } else if (entry.isFile()) {
        const bytes = await readFile(absolute);
        files.push({
          path: name,
          sizeBytes: bytes.length,
          sha256: sha256(bytes),
        });
      }
    }
  }
  await walk(root);
  const hash = createHash("sha256");
  for (const file of files) {
    const bytes = await readFile(path.join(root, ...file.path.split("/")));
    hash.update(file.path);
    hash.update("\0");
    hash.update(String(bytes.length));
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
  }
  return { files, fileCount: files.length, sha256: hash.digest("hex") };
}

async function bundleFingerprint(root) {
  const files = [];
  for (const name of (await readdir(root)).sort()) {
    const absolute = path.join(root, name);
    if (!(await stat(absolute)).isFile()) continue;
    const bytes = await readFile(absolute);
    files.push({ path: name, sizeBytes: bytes.length, sha256: sha256(bytes) });
  }
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(String(file.sizeBytes));
    hash.update("\0");
    hash.update(file.sha256);
    hash.update("\0");
  }
  return { files, sha256: hash.digest("hex") };
}

async function sourceFingerprint() {
  const files = [];
  const hash = createHash("sha256");
  for (const relativePath of sourceFiles) {
    const bytes = await readFile(path.join(repositoryRoot, relativePath));
    const fileHash = sha256(bytes);
    files.push({
      path: relativePath,
      sizeBytes: bytes.length,
      sha256: fileHash,
    });
    hash.update(relativePath);
    hash.update("\0");
    hash.update(String(bytes.length));
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
  }
  return { files, sha256: hash.digest("hex") };
}

function captureProcess(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("close", (code, signal) =>
      resolve({ code, signal, stdout, stderr }),
    );
  });
}

async function invokePrimitive(variantName, label) {
  const variant = variants[variantName];
  const output = await captureProcess(
    process.execPath,
    [
      measureScript,
      "--root",
      fixtureRoot,
      "--output-dir",
      rawRoot,
      "--cli",
      variant.cli,
      "--legacy-cli",
      variant.legacyCli,
      "--repetitions",
      "1",
      "--warmups",
      "0",
      "--label",
      label,
      "--case",
      routeId,
      "--keep-workdirs",
    ],
    repositoryRoot,
  );
  if (output.code !== 0) {
    throw new Error(
      `Measurement primitive failed for ${label}: ${output.stderr}\n${output.stdout}`,
    );
  }
  const rawPath = path.join(rawRoot, `workflow-cli-${label}.json`);
  const raw = JSON.parse(await readFile(rawPath, "utf8"));
  assert.equal(raw.status, "complete", `${label} primitive status`);
  const route = raw.cases.find(({ id }) => id === routeId);
  assert.ok(route, `${label} includes ${routeId}`);
  assert.equal(route.samples.length, 1, `${label} has one measured sample`);
  const sample = route.samples[0];
  const rootFlagIndex = sample.args.indexOf("--root");
  assert.notEqual(
    rootFlagIndex,
    -1,
    `${label} includes its isolated fixture root`,
  );
  const sampleRoot = sample.args[rootFlagIndex + 1];
  let after;
  try {
    after = await inventory(sampleRoot);
  } finally {
    await rm(path.dirname(path.dirname(sampleRoot)), {
      recursive: true,
      force: true,
    });
  }
  const beforeByPath = new Map(
    state.fixture.files.map((file) => [file.path, file]),
  );
  const afterByPath = new Map(after.files.map((file) => [file.path, file]));
  const allPaths = [
    ...new Set([...beforeByPath.keys(), ...afterByPath.keys()]),
  ].sort();
  const changedPaths = allPaths.filter(
    (name) => beforeByPath.get(name)?.sha256 !== afterByPath.get(name)?.sha256,
  );
  const expectedChangedPaths =
    changedPaths.length === 1 && changedPaths[0] === targetPath;
  const inventoryUnchanged =
    beforeByPath.size === afterByPath.size &&
    allPaths.every((name) => beforeByPath.has(name) && afterByPath.has(name));
  const untouchedFilesUnchanged = allPaths.every(
    (name) =>
      name === targetPath ||
      beforeByPath.get(name)?.sha256 === afterByPath.get(name)?.sha256,
  );
  return {
    variant: variantName,
    label,
    rawJson: path.relative(repositoryRoot, rawPath),
    rawCsv: path.relative(
      repositoryRoot,
      path.join(rawRoot, `workflow-cli-${label}.csv`),
    ),
    sample: {
      elapsedMs: sample.elapsedMs,
      setupMs: sample.setupMs,
      exitCode: sample.exitCode,
      signal: sample.signal,
      stdoutBytes: sample.stdoutBytes,
      stderrBytes: sample.stderrBytes,
      stdoutSha256: sample.stdoutSha256,
      stderrSha256: sample.stderrSha256,
      stdoutNormalizedSha256: sample.stdoutNormalizedSha256,
      stderrNormalizedSha256: sample.stderrNormalizedSha256,
      args: sample.args,
    },
    postRunFixture: {
      sha256: after.sha256,
      fileCount: after.fileCount,
      changedPaths,
      selectedPathSha256: afterByPath.get(targetPath)?.sha256 ?? null,
      inventoryUnchanged,
      untouchedFilesUnchanged,
      expectedChangedPaths,
    },
  };
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function nearestRank(values, quantile) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(quantile * sorted.length) - 1];
}

function csvCell(value) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function metric(value) {
  return Number.isFinite(value) ? value.toFixed(3) : "pending";
}

function csvFor(results) {
  const columns = [
    "type",
    "triad",
    "order",
    "variant",
    "elapsed_ms",
    "setup_ms",
    "exit_code",
    "stdout_normalized_sha256",
    "stderr_normalized_sha256",
    "changed_paths",
    "selected_path_sha256",
    "inventory_unchanged",
    "untouched_files_unchanged",
    "raw_json",
    "raw_csv",
  ];
  const rows = [columns.join(",")];
  for (const run of results.runs) {
    rows.push(
      [
        run.type,
        run.triad ?? "",
        run.order.join(">"),
        run.sample.variant,
        run.sample.sample.elapsedMs,
        run.sample.sample.setupMs,
        run.sample.sample.exitCode,
        run.sample.sample.stdoutNormalizedSha256,
        run.sample.sample.stderrNormalizedSha256,
        run.sample.postRunFixture.changedPaths.join(";"),
        run.sample.postRunFixture.selectedPathSha256,
        run.sample.postRunFixture.inventoryUnchanged,
        run.sample.postRunFixture.untouchedFilesUnchanged,
        run.sample.rawJson,
        run.sample.rawCsv,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `${rows.join("\n")}\n`;
}

function summarize(results) {
  const measured = results.runs.filter(({ type }) => type === "measured");
  const byVariant = Object.fromEntries(
    Object.keys(variants).map((variant) => {
      const rows = measured.filter(({ sample }) => sample.variant === variant);
      const elapsed = rows.map(({ sample }) => sample.sample.elapsedMs);
      return [
        variant,
        {
          count: rows.length,
          p50Ms: median(elapsed),
          p95Ms: nearestRank(elapsed, 0.95),
          elapsedMs: elapsed,
        },
      ];
    }),
  );
  const candidateVsBaseline = measured
    .filter(
      ({ triad, sample }) =>
        sample.variant === "baseline" &&
        measured.some(
          (candidate) =>
            candidate.triad === triad &&
            candidate.sample.variant === "candidate",
        ) &&
        measured.some(
          (parent) =>
            parent.triad === triad && parent.sample.variant === "parent",
        ),
    )
    .map(({ triad, sample }) => {
      const candidate = measured.find(
        (item) => item.triad === triad && item.sample.variant === "candidate",
      );
      return {
        triad,
        speedup: sample.sample.elapsedMs / candidate.sample.sample.elapsedMs,
      };
    });
  const candidateVsParent = candidateVsBaseline.map(({ triad }) => {
    const parent = measured.find(
      (item) => item.triad === triad && item.sample.variant === "parent",
    );
    const candidate = measured.find(
      (item) => item.triad === triad && item.sample.variant === "candidate",
    );
    return {
      triad,
      speedup:
        parent.sample.sample.elapsedMs / candidate.sample.sample.elapsedMs,
    };
  });
  const outputParity = [];
  for (let triad = 1; triad <= triadCount; triad += 1) {
    const rows = measured.filter((item) => item.triad === triad);
    const signatures = new Set(
      rows.map(({ sample }) =>
        JSON.stringify([
          sample.sample.exitCode,
          sample.sample.stdoutNormalizedSha256,
          sample.sample.stderrNormalizedSha256,
        ]),
      ),
    );
    outputParity.push({
      triad,
      matched: rows.length === 3 && signatures.size === 1,
    });
  }
  const allUntouchedFilesParity = results.runs.every(
    ({ sample }) =>
      sample.postRunFixture.inventoryUnchanged &&
      sample.postRunFixture.untouchedFilesUnchanged &&
      sample.postRunFixture.expectedChangedPaths,
  );
  const selectedOutputHashes = Object.fromEntries(
    Object.keys(variants).map((variant) => [
      variant,
      [
        ...new Set(
          measured
            .filter(({ sample }) => sample.variant === variant)
            .map(({ sample }) => sample.postRunFixture.selectedPathSha256),
        ),
      ],
    ]),
  );
  const selectedOutputParity =
    new Set(Object.values(selectedOutputHashes).flat()).size === 1;
  const exactExitParity = results.runs.every(
    ({ sample }) =>
      sample.sample.exitCode === 0 && sample.sample.signal === null,
  );
  const pairedSpeedups = candidateVsBaseline.map(({ speedup }) => speedup);
  return {
    byVariant,
    candidateVsBaseline: {
      pairedMedianSpeedup: median(pairedSpeedups),
      perTriad: candidateVsBaseline,
    },
    candidateVsParent: {
      pairedMedianSpeedup: median(
        candidateVsParent.map(({ speedup }) => speedup),
      ),
      perTriad: candidateVsParent,
    },
    outputParity,
    selectedOutputHashes,
    gates: {
      twentyTriads: triadCount === 20 && outputParity.length === triadCount,
      exactExitParity,
      exactOutputParity: outputParity.every(({ matched }) => matched),
      selectedOutputParity,
      untouchedFileParity: allUntouchedFilesParity,
      candidateP50AtMost10xTarget:
        byVariant.candidate.p50Ms <= candidateP50LimitMs,
      candidateP95AtMostParentLimit:
        byVariant.candidate.p95Ms <= parentP95LimitMs,
      rawPairedMedianSpeedupAtLeast10x: median(pairedSpeedups) >= 10,
    },
  };
}

function reportFor(results) {
  const { summary, metadata } = results;
  const lines = [
    "# Targeted formatter checked-diagnostic reuse benchmark",
    "",
    `Status: **${results.status}**`,
    `Route: ${routeId} on the pinned 69-file fixture; only ${targetPath} may change.`,
    `Run bounds: ${metadata.startedAtUTC} UTC (${metadata.startedAtIST}) to ${metadata.finishedAtUTC} UTC (${metadata.finishedAtIST}).`,
    `Fixture: ${metadata.fixture.fileCount} files; SHA-256 ${metadata.fixture.sha256}.`,
    `Measurement primitive SHA-256: ${metadata.measureScriptSha256}.`,
    `Candidate source SHA-256: ${metadata.candidateSource.sha256}.`,
    "",
    "## Built bundles",
    "",
    "| Variant | Commit | Bundle SHA-256 | Files |",
    "|---|---|---|---:|",
    ...Object.entries(metadata.variants).map(
      ([name, variant]) =>
        `| ${name} | \`${variant.commit}\` | \`${variant.bundle.sha256}\` | ${variant.bundle.files.length} |`,
    ),
    "",
    "## Route results",
    "",
    "| Variant | n | p50 ms | p95 ms |",
    "|---|---:|---:|---:|",
    ...Object.entries(summary.byVariant).map(
      ([name, row]) =>
        `| ${name} | ${row.count} | ${metric(row.p50Ms)} | ${metric(row.p95Ms)} |`,
    ),
    "",
    `Candidate paired median speedup vs 28c6ebe: ${metric(summary.candidateVsBaseline.pairedMedianSpeedup)}x.`,
    `Candidate paired median speedup vs ce549c9: ${metric(summary.candidateVsParent.pairedMedianSpeedup)}x.`,
    "",
    `Gate limits: candidate p50 ≤${candidateP50LimitMs.toFixed(3)} ms (10x of the preserved 2,843.790 ms baseline p50); candidate p95 ≤${parentP95LimitMs.toFixed(3)} ms (preserved immediate-parent p95). Raw paired median speedup must also be at least 10x.`,
    "",
    "## Parity and order",
    "",
    `Measured order per triad: ${metadata.measuredOrder.map((row) => row.order.join(">")).join(", ")}. Every six-position cycle contains all variant permutations; the final block is truncated after 20 triads.`,
    `Warmups: ${warmupsPerVariant} per variant, completed before measured triads.`,
    `Exact normalized stdout/stderr and exit parity: ${summary.gates.exactOutputParity && summary.gates.exactExitParity ? "passed" : "failed"}.`,
    `Selected-target post-write hashes: ${summary.gates.selectedOutputParity ? "identical across all variants and samples" : "mismatch"}.`,
    `Untouched-file and inventory parity: ${summary.gates.untouchedFileParity ? "passed; only the selected Spec changed" : "failed"}.`,
    "",
    "## Acceptance gates",
    "",
    ...Object.entries(summary.gates).map(
      ([name, passed]) => `- ${passed ? "PASS" : "FAIL"}: ${name}`,
    ),
    "",
    "Raw per-invocation JSON/CSV files are under `raw-runs/`. The aggregate JSON and CSV retain each triad sample and its paired speedup. Historical cumulative measurements are not combined with this route-specific result.",
    "",
  ];
  return lines.join("\n");
}

function writeArtifacts(results) {
  const stem = "workflow-cli-targeted-format-reuse-2026-09-30";
  return Promise.all([
    writeFile(
      path.join(outputRoot, `${stem}.json`),
      `${JSON.stringify(results, null, 2)}\n`,
    ),
    writeFile(path.join(outputRoot, `${stem}.csv`), csvFor(results)),
    writeFile(path.join(outputRoot, `${stem}-summary.md`), reportFor(results)),
  ]);
}

const startedAt = new Date();
await mkdir(rawRoot, { recursive: true });
const fixture = await inventory(fixtureRoot);
assert.equal(fixture.fileCount, 69);
assert.equal(
  fixture.sha256,
  "35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33",
  "fixture bytes match the pinned cumulative CLI fixture",
);
const candidateSource = await sourceFingerprint();
const metadata = {
  startedAtUTC: startedAt.toISOString(),
  startedAtIST: istTimestamp(startedAt),
  routeId,
  targetPath,
  fixture: { fileCount: fixture.fileCount, sha256: fixture.sha256 },
  measureScriptSha256: sha256(await readFile(measureScript)),
  sourceFiles,
  candidateSource,
  variants: {},
  warmupsPerVariant,
  measuredOrder: Array.from({ length: triadCount }, (_, index) => ({
    triad: index + 1,
    order: orders[index % orders.length],
  })),
};
for (const [name, variant] of Object.entries(variants)) {
  const workspace = variant.worktree;
  const commit = workspace
    ? git(workspace, "rev-parse", "HEAD")
    : variant.commit;
  assert.equal(commit, variant.commit, `${name} source commit`);
  metadata.variants[name] = {
    commit,
    bundle: await bundleFingerprint(variant.bundleRoot),
  };
}
metadata.baselineLimitP50Ms = baselineP50Ms;
metadata.candidateP50LimitMs = candidateP50LimitMs;
metadata.parentP95LimitMs = parentP95LimitMs;
const primitiveHashBefore = metadata.measureScriptSha256;
const state = {
  schemaVersion: 1,
  status: "running",
  metadata,
  fixture,
  runs: [],
  summary: null,
};
state.summary = summarize(state);
await writeArtifacts(state);

async function addRun(type, triad, order, variantName) {
  const started = new Date();
  const label =
    type === "warmup"
      ? `triad-warmup-${String(triad).padStart(2, "0")}-${variantName}`
      : `triad-${String(triad).padStart(2, "0")}-${variantName}`;
  process.stdout.write(
    `${type} ${triad}: ${order.join(">")}; running ${variantName}\n`,
  );
  const sample = await invokePrimitive(variantName, label);
  const run = {
    type,
    triad: type === "measured" ? triad : null,
    order,
    startedAtUTC: started.toISOString(),
    startedAtIST: istTimestamp(started),
    finishedAtUTC: new Date().toISOString(),
    sample,
  };
  state.runs.push(run);
  state.summary = summarize(state);
  await writeArtifacts(state);
  return run;
}

try {
  for (const variantName of orders[0]) {
    await addRun("warmup", 1, orders[0], variantName);
  }
  for (let triad = 1; triad <= triadCount; triad += 1) {
    const order = orders[(triad - 1) % orders.length];
    for (const variantName of order) {
      await addRun("measured", triad, order, variantName);
    }
  }
  assert.equal(
    sha256(await readFile(measureScript)),
    primitiveHashBefore,
    "repo measurement primitive remains unchanged during the run",
  );
  const afterSource = await sourceFingerprint();
  assert.deepEqual(
    afterSource,
    candidateSource,
    "candidate source stayed fixed during triads",
  );
  state.summary = summarize(state);
  state.status = Object.values(state.summary.gates).every(Boolean)
    ? "complete"
    : "completed-with-gate-failures";
} catch (error) {
  state.status = "setup-failed";
  state.error = error instanceof Error ? error.message : String(error);
} finally {
  const finishedAt = new Date();
  metadata.finishedAtUTC = finishedAt.toISOString();
  metadata.finishedAtIST = istTimestamp(finishedAt);
  await writeArtifacts(state);
}
process.stdout.write(
  `Benchmark ${state.status}; raw outputs: ${rawRoot}; report: ${path.join(outputRoot, "workflow-cli-targeted-format-reuse-2026-09-30-summary.md")}\n`,
);
if (state.status !== "complete") process.exitCode = 1;
