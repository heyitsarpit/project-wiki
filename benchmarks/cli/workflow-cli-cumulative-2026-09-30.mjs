#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdir,
  readFile,
  rm,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = path.resolve(path.dirname(scriptPath), "../..");
const outputRoot = path.join(repositoryRoot, "benchmarks/cli/cumulative-2026-09-30");
const rawRoot = path.join(outputRoot, "raw-runs");
const fixtureRoot = "/private/tmp/workflow-cli-cumulative-fixture-20260930";
const measureScript = path.join(
  repositoryRoot,
  "scripts/bench/cli/measure-workflow-cli-cumulative.mjs",
);
const variants = {
  baseline: {
    revision: "28c6ebe",
    fullRevision: "28c6ebe931e8de9af7f4083161183dcee3cb3690",
    cli: "/private/tmp/spec-cumulative-20260930-baseline/dist/workflow-cli/workflow-cli.mjs",
  },
  current: {
    revision: "cb82f73",
    fullRevision: "cb82f73dec4c60f9efd0fd6040b8b7791cb7936f",
    cli: "/private/tmp/spec-cumulative-20260930-current/dist/workflow-cli/workflow-cli-bootstrap.mjs",
  },
};
const routeIds = [
  "cli-help",
  "cli-version",
  "check-root-flag",
  "query-list-task",
  "query-show-task",
  "query-next",
  "repair-migrate-spec-refs-dry-run",
  "repair-format-check",
  "repair-format-check-targeted",
  "repair-format-write",
  "repair-format-write-targeted",
];
const sampleCount = 20;
const warmupsPerVariant = 2;
const jsonOutput = path.join(outputRoot, "workflow-cli-cumulative-2026-09-30.json");
const csvOutput = path.join(outputRoot, "workflow-cli-cumulative-2026-09-30.csv");
const reportOutput = path.join(
  outputRoot,
  "workflow-cli-cumulative-2026-09-30-summary.md",
);
const partialOutput = `${jsonOutput}.partial`;

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function istTimestamp(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

function git(...args) {
  const result = spawnSync("git", args, {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function treeFingerprint(root) {
  const files = [];
  async function walk(directory, relative = "") {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    );
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(absolute, name);
      else if (entry.isFile()) files.push({ name, bytes: await readFile(absolute) });
    }
  }
  await walk(root);
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.name);
    hash.update("\0");
    hash.update(String(file.bytes.length));
    hash.update("\0");
    hash.update(file.bytes);
    hash.update("\0");
  }
  return { sha256: hash.digest("hex"), fileCount: files.length };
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

const startedAt = new Date();
const fixture = await treeFingerprint(fixtureRoot);
assert.equal(fixture.fileCount, 69);
assert.equal(
  fixture.sha256,
  "35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33",
  "CLI fixture matches the preserved pinned fixture",
);
for (const [variant, metadata] of Object.entries(variants)) {
  assert.equal(git("rev-parse", `${metadata.revision}^{commit}`), metadata.fullRevision);
  await stat(metadata.cli);
  metadata.cliSha256 = sha256(await readFile(metadata.cli));
  metadata.sourceTree = git("rev-parse", `${metadata.fullRevision}^{tree}`);
}
const runnerHash = sha256(await readFile(measureScript));
const metadata = {
  name: "Cumulative workflow CLI comparison",
  startedAtUTC: startedAt.toISOString(),
  startedAtIST: istTimestamp(startedAt),
  revisions: Object.fromEntries(
    Object.entries(variants).map(([name, value]) => [name, {
      commit: value.fullRevision,
      tree: value.sourceTree,
      cliPath: value.cli,
      cliSha256: value.cliSha256,
    }]),
  ),
  harness: {
    commit: git("rev-parse", "HEAD"),
    runner: path.relative(repositoryRoot, scriptPath),
    runnerSha256: runnerHash,
    measureScript: path.relative(repositoryRoot, measureScript),
    measureScriptSha256: sha256(await readFile(measureScript)),
  },
  fixture: {
    root: fixtureRoot,
    fileCount: fixture.fileCount,
    sha256: fixture.sha256,
    counts: {
      files: 69,
      artifactFiles: 66,
      lines: 25746,
      tasks: 1025,
    },
  },
  environment: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpuModel: os.cpus()[0]?.model ?? "unknown",
    cpuCount: os.cpus().length,
  },
  protocol: {
    routes: routeIds,
    measuredPairs: sampleCount,
    warmupsPerVariant: warmupsPerVariant,
    order: "odd pairs baseline>current; even pairs current>baseline",
    routeOrderWithinInvocation: "fixed route list order; baseline/current invocation order alternates per pair",
    repetitionsPerRunnerInvocation: 1,
    runnerWarmupsPerInvocation: 0,
    fixtureReset: "fresh recursive copy outside every timed CLI call",
    signatureNormalization:
      "SHA-256 of stdout/stderr after replacing only the per-sample temporary workdir with <SCRATCH> and the fixed fixture-root prefix with <FIXTURE>; raw hashes are retained too.",
    serialTiming: true,
  },
};
const state = {
  schemaVersion: 1,
  status: "running",
  metadata,
  preflight: {
    baseline: "workflow-cli-cumulative-preflight-baseline.json",
    current: "workflow-cli-cumulative-preflight-current.json",
    normalizedSignaturesMatched: null,
  },
  runs: [],
  routes: [],
};

await mkdir(rawRoot, { recursive: true });
await writeFile(partialOutput, `${JSON.stringify(state, null, 2)}\n`);

async function runOne({ type, pair, order, variant }) {
  const label = `cumulative-${type}-${String(pair).padStart(2, "0")}-${variant}`;
  const runStarted = new Date();
  const argumentsForRunner = [
    measureScript,
    "--root", fixtureRoot,
    "--output-dir", rawRoot,
    "--cli", variants[variant].cli,
    "--repetitions", "1",
    "--warmups", "0",
    "--timeout-ms", "120000",
    "--label", label,
    ...routeIds.flatMap((id) => ["--case", id]),
  ];
  process.stdout.write(
    `${type} ${String(pair).padStart(2, "0")} ${order} ${variant} started ${runStarted.toISOString()}\n`,
  );
  const child = spawnSync(process.execPath, argumentsForRunner, {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 180000,
    env: process.env,
  });
  if (child.stdout) process.stdout.write(child.stdout);
  if (child.stderr) process.stderr.write(child.stderr);
  if (child.error || child.status !== 0) {
    throw new Error(
      `${label} failed (${child.status ?? child.error}): ${(child.stderr ?? "").slice(-6000)}`,
    );
  }
  const jsonPath = path.join(rawRoot, `workflow-cli-${label}.json`);
  const result = JSON.parse(await readFile(jsonPath, "utf8"));
  assert.equal(result.status, "complete", `${label} completed cleanly`);
  assert.equal(result.cases.length, routeIds.length, `${label} route count`);
  const completedAt = new Date();
  state.runs.push({
    type,
    pair,
    order,
    variant,
    label,
    json: path.relative(outputRoot, jsonPath),
    startedAtUTC: runStarted.toISOString(),
    finishedAtUTC: completedAt.toISOString(),
    harnessStatus: result.status,
  });
  for (const route of result.cases) {
    assert.equal(route.status, "complete", `${label}/${route.id} available`);
    assert.equal(route.samples.length, 1, `${label}/${route.id} sample count`);
    const sample = route.samples[0];
    const entry = {
      type,
      pair: type === "measured" ? pair : null,
      warmupIndex: type === "warmup" ? pair : null,
      order,
      variant,
      expectedExitCode: route.expectedExitCode,
      sample,
    };
    let destination = state.routes.find((item) => item.id === route.id);
    if (!destination) {
      destination = {
        id: route.id,
        name: route.name,
        family: route.family,
        invocation: route.invocation,
        expectedExitCode: route.expectedExitCode,
        samples: [],
      };
      state.routes.push(destination);
    }
    destination.samples.push(entry);
  }
  await writeFile(partialOutput, `${JSON.stringify(state, null, 2)}\n`);
}

function renderCsv() {
  const rows = [[
    "route_id", "route_name", "family", "invocation", "phase", "pair",
    "execution_order", "variant", "elapsed_ms", "setup_ms", "exit_code",
    "expected_exit_code", "stdout_bytes", "stderr_bytes", "stdout_sha256",
    "stderr_sha256", "stdout_normalized_sha256", "stderr_normalized_sha256",
    "input_sha256", "raw_run_json",
  ]];
  for (const route of state.routes) {
    for (const item of route.samples) {
      const run = state.runs.find((x) => x.type === item.type && x.pair === (item.pair ?? item.warmupIndex) && x.variant === item.variant);
      rows.push([
        route.id, route.name, route.family, route.invocation, item.type,
        item.pair ?? "", item.order, item.variant, item.sample.elapsedMs,
        item.sample.setupMs, item.sample.exitCode, item.expectedExitCode,
        item.sample.stdoutBytes, item.sample.stderrBytes,
        item.sample.stdoutSha256, item.sample.stderrSha256,
        item.sample.stdoutNormalizedSha256, item.sample.stderrNormalizedSha256,
        item.sample.inputSha256, run?.json,
      ]);
    }
  }
  return `${rows.map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
}

function renderReport() {
  const table = [
    "| Route | Baseline p50 (ms) | Integrated p50 (ms) | Median paired ratio | Parity |",
    "| --- | ---: | ---: | ---: | --- |",
  ];
  for (const route of state.routes) {
    const summary = route.summary;
    table.push(
      `| \`${route.id}\` | ${summary.baselineMedianMs.toFixed(3)} | ${summary.currentMedianMs.toFixed(3)} | ${summary.parityVerified ? `${summary.medianPairedRatio.toFixed(3)}×` : "not claimed"} | ${summary.normalizedSignatureMatches}/${sampleCount} pairs${summary.parityVerified ? "" : " (mismatch)"} |`,
    );
  }
  return [
    "# Cumulative workflow CLI benchmark",
    "",
    `Run started ${metadata.startedAtUTC} UTC / ${metadata.startedAtIST} IST. Baseline is \`${variants.baseline.fullRevision}\`; integrated HEAD is \`${variants.current.fullRevision}\`.`,
    "",
    `CLI fixture: ${fixture.fileCount} files; SHA-256 \`${fixture.sha256}\` (pinned 69-file / 25,746-line generated fixture).`,
    "",
    "## Per-route results",
    "",
    ...table,
    "",
    "Ratios are baseline latency divided by integrated latency, reported route by route. No composite score is computed. Ratios are shown only when the preflight and all 20 measured pairs have expected exit status and matching normalized stdout/stderr signatures.",
    "",
    "## Method and limits",
    "",
    `- ${sampleCount} alternating paired samples per route after ${warmupsPerVariant} discarded warmups per variant; odd pairs run baseline then integrated, even pairs reverse the order. Each runner invocation measures the fixed 11-route list serially, in the same order for both variants.`,
    "- Each timed command gets a fresh recursive copy of the pinned fixture; copying and route preparation happen outside the timed CLI process. Format writes mutate only their temporary copy.",
    "- Output parity uses raw SHA-256 values plus normalized SHA-256 values that replace only the exact per-sample temporary workdir with \`<SCRATCH>\` and the fixed fixture-root prefix with \`<FIXTURE>\`. No other output content is filtered.",
    `- Node ${metadata.environment.node}; ${metadata.environment.platform}/${metadata.environment.arch}; ${metadata.environment.cpuModel}. One machine only; no cross-platform claim.`,
    "- The two format-check routes expect exit code 1 because the pinned fixture is intentionally unformatted; both revisions produced the same exit and normalized output signatures.",
    "",
    "## Raw artifacts",
    "",
    "- [Per-sample JSON](workflow-cli-cumulative-2026-09-30.json) · [CSV](workflow-cli-cumulative-2026-09-30.csv) · [runner](../workflow-cli-cumulative-2026-09-30.mjs) · [instrumented measurement script](../../scripts/bench/cli/measure-workflow-cli-cumulative.mjs)",
    "- Individual invocation JSON/CSV/summary files are retained in `raw-runs/`; preflight JSON/CSV are in `preflight/`.",
    "- Baseline CLI SHA-256: `" + variants.baseline.cliSha256 + "`; integrated CLI SHA-256: `" + variants.current.cliSha256 + "`.",
    "",
  ].join("\n");
}

const preflightRoot = path.join(outputRoot, "preflight");
const preflightBaseline = JSON.parse(
  await readFile(path.join(preflightRoot, "workflow-cli-cumulative-preflight-baseline.json"), "utf8"),
);
const preflightCurrent = JSON.parse(
  await readFile(path.join(preflightRoot, "workflow-cli-cumulative-preflight-current.json"), "utf8"),
);
const preflightMatches = routeIds.every((id) => {
  const before = preflightBaseline.cases.find((route) => route.id === id);
  const after = preflightCurrent.cases.find((route) => route.id === id);
  return before?.status === "complete" && after?.status === "complete" &&
    before.samples[0].exitCode === before.expectedExitCode &&
    after.samples[0].exitCode === after.expectedExitCode &&
    before.samples[0].stdoutNormalizedSha256 === after.samples[0].stdoutNormalizedSha256 &&
    before.samples[0].stderrNormalizedSha256 === after.samples[0].stderrNormalizedSha256;
});
assert.ok(preflightMatches, "all preflight routes have matching normalized signatures");
state.preflight.normalizedSignaturesMatched = true;
await writeFile(partialOutput, `${JSON.stringify(state, null, 2)}\n`);

try {
  for (let warmup = 1; warmup <= warmupsPerVariant; warmup += 1) {
    const order = warmup % 2 === 1
      ? ["baseline", "current"]
      : ["current", "baseline"];
    for (const variant of order) {
      await runOne({ type: "warmup", pair: warmup, order: order.join(">"), variant });
    }
  }
  for (let pair = 1; pair <= sampleCount; pair += 1) {
    const order = pair % 2 === 1
      ? ["baseline", "current"]
      : ["current", "baseline"];
    for (const variant of order) {
      await runOne({ type: "measured", pair, order: order.join(">"), variant });
    }
    process.stdout.write(`Completed paired invocation ${pair}/${sampleCount}.\n`);
  }
} catch (error) {
  state.status = "failed-partial";
  state.failure = error instanceof Error ? error.message : String(error);
  await writeFile(partialOutput, `${JSON.stringify(state, null, 2)}\n`);
  throw error;
}

for (const route of state.routes) {
  const measured = route.samples.filter((sample) => sample.type === "measured");
  const baseline = measured.filter((sample) => sample.variant === "baseline");
  const current = measured.filter((sample) => sample.variant === "current");
  assert.equal(baseline.length, sampleCount, `${route.id} baseline samples`);
  assert.equal(current.length, sampleCount, `${route.id} current samples`);
  const pairedRatios = [];
  const mismatches = [];
  let matchingSignatures = 0;
  for (let pair = 1; pair <= sampleCount; pair += 1) {
    const left = baseline.find((sample) => sample.pair === pair).sample;
    const right = current.find((sample) => sample.pair === pair).sample;
    if (
      left.exitCode !== route.expectedExitCode ||
      right.exitCode !== route.expectedExitCode
    ) mismatches.push({ pair, reason: "unexpected exit code" });
    const signaturesMatch =
      left.stdoutNormalizedSha256 === right.stdoutNormalizedSha256 &&
      left.stderrNormalizedSha256 === right.stderrNormalizedSha256;
    if (signaturesMatch) matchingSignatures += 1;
    else mismatches.push({ pair, reason: "normalized output signature mismatch" });
    pairedRatios.push(left.elapsedMs / right.elapsedMs);
  }
  route.summary = {
    baselineMedianMs: median(baseline.map((sample) => sample.sample.elapsedMs)),
    currentMedianMs: median(current.map((sample) => sample.sample.elapsedMs)),
    baselineP95Ms: nearestRank(baseline.map((sample) => sample.sample.elapsedMs), 0.95),
    currentP95Ms: nearestRank(current.map((sample) => sample.sample.elapsedMs), 0.95),
    medianPairedRatio: median(pairedRatios),
    normalizedSignatureMatches: matchingSignatures,
    measuredPairs: sampleCount,
    parityVerified: mismatches.length === 0 && state.preflight.normalizedSignaturesMatched,
    mismatches,
  };
}

const finishedAt = new Date();
state.status = "complete";
state.metadata.finishedAtUTC = finishedAt.toISOString();
state.metadata.finishedAtIST = istTimestamp(finishedAt);
state.metadata.durationSeconds = Number(((finishedAt - startedAt) / 1000).toFixed(3));
const csv = renderCsv();
const report = renderReport();
await writeFile(jsonOutput, `${JSON.stringify(state, null, 2)}\n`);
await writeFile(csvOutput, csv);
await writeFile(reportOutput, report);
await stat(jsonOutput);
await rm(partialOutput, { force: true });
process.stdout.write(
  `Cumulative CLI matrix complete: ${routeIds.length} routes, ${sampleCount} pairs each.\n${jsonOutput}\n${csvOutput}\n${reportOutput}\n`,
);
