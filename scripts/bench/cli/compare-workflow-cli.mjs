#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const usage = [
  "Usage:",
  "  node scripts/bench/cli/compare-workflow-cli.mjs",
  "    --before <benchmark.json> --after <benchmark.json>",
  "    --output-dir <directory> --repetitions <n>",
].join("\n");

function parseArgs(args) {
  const options = {};
  const valueFlags = new Set([
    "--before",
    "--after",
    "--output-dir",
    "--repetitions",
  ]);

  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === "--help" || flag === "-h") {
      options.help = true;
      continue;
    }
    if (!valueFlags.has(flag)) throw new Error(`Unknown option: ${flag}`);
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`${flag} requires a value.`);
    }
    options[flag.slice(2).replaceAll("-", "")] = value;
    index += 1;
  }

  if (options.help) return options;
  for (const key of ["before", "after", "outputdir", "repetitions"]) {
    if (options[key] === undefined) {
      throw new Error(`--${key === "outputdir" ? "output-dir" : key} is required.`);
    }
  }

  const repetitions = Number(options.repetitions);
  if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 100) {
    throw new Error("--repetitions must be an integer from 1 through 100.");
  }
  return {
    before: resolve(options.before),
    after: resolve(options.after),
    outputDir: resolve(options.outputdir),
    repetitions,
  };
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readRun(path, label) {
  let run;
  try {
    run = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error(`${label} benchmark JSON is unreadable or invalid.`);
  }
  if (!isRecord(run)) throw new Error(`${label} benchmark must be a JSON object.`);
  if (run.schemaVersion !== 1) {
    throw new Error(`${label} benchmark has an unsupported schema version.`);
  }
  if (run.status !== "complete") {
    throw new Error(`${label} benchmark is not complete.`);
  }

  const fixtureHash = run.fixture?.datasetIdentity?.value;
  if (
    run.fixture?.datasetIdentity?.algorithm !== "sha256" ||
    typeof fixtureHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(fixtureHash)
  ) {
    throw new Error(`${label} benchmark has no valid fixture dataset SHA-256.`);
  }
  if (typeof run.revision !== "string" || !/^[a-f0-9]{40}$/.test(run.revision)) {
    throw new Error(`${label} benchmark has no valid source revision.`);
  }
  const cliEntryHash = run.cli?.sha256;
  if (typeof cliEntryHash !== "string" || !/^[a-f0-9]{64}$/.test(cliEntryHash)) {
    throw new Error(`${label} benchmark has no valid CLI entry SHA-256.`);
  }

  const declaredRepetitions = run.parameters?.repetitions;
  const declaredWarmups = run.parameters?.warmups;
  if (!Number.isSafeInteger(declaredRepetitions) || declaredRepetitions < 1) {
    throw new Error(`${label} benchmark has no valid declared repetition count.`);
  }
  if (!Number.isSafeInteger(declaredWarmups) || declaredWarmups < 0) {
    throw new Error(`${label} benchmark has no valid declared warmup count.`);
  }
  if (!Array.isArray(run.cases) || run.cases.length === 0) {
    throw new Error(`${label} benchmark has no route cases.`);
  }

  return {
    fixtureHash,
    label: typeof run.label === "string" ? run.label : "unlabeled",
    harnessRevision: run.revision,
    cliPath: run.cli?.path,
    cliEntryHash,
    legacyPath: run.cli?.legacyPath ?? "unavailable",
    legacyEntryHash: run.cli?.legacySha256 ?? "unavailable",
    packageBinExists: run.cli?.packageBinExists,
    packageBinPath: run.cli?.packageBinPath ?? "unavailable",
    declaredRepetitions,
    declaredWarmups,
    nodeVersion: run.parameters?.nodeVersion ?? "unknown",
    platform: run.parameters?.platform ?? "unknown",
    arch: run.parameters?.arch ?? "unknown",
    cases: run.cases,
  };
}

function validateCases(run, label, requestedRepetitions) {
  const cases = new Map();
  for (const route of run.cases) {
    if (!isRecord(route) || typeof route.id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(route.id)) {
      throw new Error(`${label} benchmark contains an invalid route ID.`);
    }
    if (cases.has(route.id)) {
      throw new Error(`${label} benchmark contains duplicate route ID "${route.id}".`);
    }
    if (
      typeof route.family !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(route.family) ||
      typeof route.invocation !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(route.invocation)
    ) {
      throw new Error(`${label} route "${route.id}" has invalid route metadata.`);
    }
    if (route.status !== "complete") {
      throw new Error(`${label} route "${route.id}" is incomplete or failed.`);
    }
    if (
      !Number.isSafeInteger(route.expectedExitCode) ||
      !Array.isArray(route.samples)
    ) {
      throw new Error(`${label} route "${route.id}" has incomplete sample metadata.`);
    }
    if (run.declaredRepetitions < requestedRepetitions) {
      throw new Error(
        `${label} run declares ${run.declaredRepetitions} measured repetitions; ${requestedRepetitions} requested.`,
      );
    }

    const warmups = [];
    const measured = [];
    for (const sample of route.samples) {
      if (!isRecord(sample) || typeof sample.warmup !== "boolean") {
        throw new Error(`${label} route "${route.id}" has an incomplete sample.`);
      }
      if (
        !Number.isSafeInteger(sample.iteration) ||
        sample.iteration < 1 ||
        typeof sample.elapsedMs !== "number" ||
        !Number.isFinite(sample.elapsedMs) ||
        sample.elapsedMs < 0 ||
        !Number.isSafeInteger(sample.exitCode) ||
        sample.signal !== null ||
        sample.error !== null
      ) {
        throw new Error(`${label} route "${route.id}" has a failed or incomplete sample.`);
      }
      if (sample.exitCode !== route.expectedExitCode) {
        throw new Error(`${label} route "${route.id}" has a sample with an unexpected exit code.`);
      }
      (sample.warmup ? warmups : measured).push(sample);
    }

    if (warmups.length !== run.declaredWarmups) {
      throw new Error(
        `${label} route "${route.id}" has ${warmups.length} warmups; expected ${run.declaredWarmups}.`,
      );
    }
    if (measured.length !== run.declaredRepetitions) {
      throw new Error(
        `${label} route "${route.id}" has ${measured.length} measured samples; expected ${run.declaredRepetitions}.`,
      );
    }
    if (measured.length < requestedRepetitions) {
      throw new Error(
        `${label} route "${route.id}" has ${measured.length} measured samples; ${requestedRepetitions} requested.`,
      );
    }
    for (const group of [warmups, measured]) {
      const iterations = group.map((sample) => sample.iteration).sort((a, b) => a - b);
      if (iterations.some((iteration, index) => iteration !== index + 1)) {
        throw new Error(`${label} route "${route.id}" has missing or duplicate sample iterations.`);
      }
    }

    cases.set(route.id, {
      id: route.id,
      family: route.family,
      invocation: route.invocation,
      expectedExitCode: route.expectedExitCode,
      measuredMs: measured.map((sample) => sample.elapsedMs),
      samples: route.samples,
    });
  }
  return cases;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function formatNumber(value, digits = 3) {
  return value.toFixed(digits);
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function renderReport(rows, beforeRun, afterRun, requestedRepetitions) {
  const headers = [
    "route_id",
    "family",
    "invocation",
    "expected_exit_code",
    "before_samples",
    "after_samples",
    "before_median_ms",
    "after_median_ms",
    "delta_ms",
    "change_percent",
    "speedup_nx",
    "paired_samples",
    "exit_status_parity_samples",
    "stdout_bytes_parity_samples",
    "stderr_bytes_parity_samples",
    "stdout_sha256_parity_samples",
    "stderr_sha256_parity_samples",
    "raw_output_hash_parity_samples",
  ];
  const valuesFor = (row) => [
    row.id,
    row.family,
    row.invocation,
    row.expectedExitCode,
    row.beforeSamples,
    row.afterSamples,
    formatNumber(row.beforeMedianMs),
    formatNumber(row.afterMedianMs),
    formatNumber(row.deltaMs),
    row.changePercent === null ? "n/a" : formatNumber(row.changePercent, 2),
    row.speedupNx === null ? "n/a" : String(row.speedupNx),
    row.pairedSamples,
    row.exitStatusParitySamples,
    row.stdoutBytesParitySamples,
    row.stderrBytesParitySamples,
    row.stdoutHashParitySamples,
    row.stderrHashParitySamples,
    row.rawOutputHashParitySamples,
  ];
  const csv = [headers, ...rows.map(valuesFor)]
    .map((line) => line.map(csvCell).join(","))
    .join("\n") + "\n";
  const markdownRows = rows.map((row) => {
    const values = valuesFor(row);
    if (row.changePercent === null) values[8] = "n/a";
    return `| ${values.join(" | ")} |`;
  });
  const parityTotals = rows.reduce((totals, row) => ({
    pairedSamples: totals.pairedSamples + row.pairedSamples,
    exitStatusParitySamples: totals.exitStatusParitySamples + row.exitStatusParitySamples,
    stdoutBytesParitySamples: totals.stdoutBytesParitySamples + row.stdoutBytesParitySamples,
    stderrBytesParitySamples: totals.stderrBytesParitySamples + row.stderrBytesParitySamples,
    stdoutHashParitySamples: totals.stdoutHashParitySamples + row.stdoutHashParitySamples,
    stderrHashParitySamples: totals.stderrHashParitySamples + row.stderrHashParitySamples,
    rawOutputHashParitySamples: totals.rawOutputHashParitySamples + row.rawOutputHashParitySamples,
    routesWithAnyRawHashMismatch: totals.routesWithAnyRawHashMismatch +
      Number(row.rawOutputHashParitySamples !== row.pairedSamples),
  }), {
    pairedSamples: 0,
    exitStatusParitySamples: 0,
    stdoutBytesParitySamples: 0,
    stderrBytesParitySamples: 0,
    stdoutHashParitySamples: 0,
    stderrHashParitySamples: 0,
    rawOutputHashParitySamples: 0,
    routesWithAnyRawHashMismatch: 0,
  });
  const markdown = [
    "# Workflow CLI benchmark comparison",
    "",
    `- Fixture dataset SHA-256: \`${beforeRun.fixtureHash}\``,
    `- CLI artifact labels before / after: \`${beforeRun.label}\` / \`${afterRun.label}\``,
    `- Packed CLI paths before / after: \`${beforeRun.cliPath}\` / \`${afterRun.cliPath}\``,
    `- CLI entry SHA-256 before / after: \`${beforeRun.cliEntryHash}\` / \`${afterRun.cliEntryHash}\``,
    `- Legacy CLI SHA-256 before / after: \`${beforeRun.legacyEntryHash}\` / \`${afterRun.legacyEntryHash}\``,
    `- Harness package-bin entry exists: ${beforeRun.packageBinExists} before, ${afterRun.packageBinExists} after (declared path: \`${afterRun.packageBinPath}\`); explicit packed entry paths above were used for timing.`,
    `- Benchmark harness checkout revision before / after: \`${beforeRun.harnessRevision}\` / \`${afterRun.harnessRevision}\` (this is not the CLI source revision).`,
    `- Runtime before / after: \`${beforeRun.nodeVersion} ${beforeRun.platform}/${beforeRun.arch}\` / \`${afterRun.nodeVersion} ${afterRun.platform}/${afterRun.arch}\``,
    "- The run labels and entry hashes identify the packed artifacts; this comparison spans all changes between those artifacts and does not isolate one change.",
    `- Measured repetitions per route: ${requestedRepetitions}; warmups: ${beforeRun.declaredWarmups} before and ${afterRun.declaredWarmups} after.`,
    "- Medians use all successful measured `elapsedMs` samples; warmups are excluded.",
    "- Delta is after minus before; percent change is delta divided by before. Negative values mean lower elapsed time after the change.",
    "- `speedup_nx` is the unrounded `beforeMedian / afterMedian`; values above 1 are faster after the change.",
    `- Paired output samples: ${parityTotals.pairedSamples}; exit-status parity: ${parityTotals.exitStatusParitySamples}/${parityTotals.pairedSamples}; stdout/stderr byte-count parity: ${parityTotals.stdoutBytesParitySamples}/${parityTotals.pairedSamples} and ${parityTotals.stderrBytesParitySamples}/${parityTotals.pairedSamples}; stdout/stderr SHA-256 parity: ${parityTotals.stdoutHashParitySamples}/${parityTotals.pairedSamples} and ${parityTotals.stderrHashParitySamples}/${parityTotals.pairedSamples}; exact combined hash parity: ${parityTotals.rawOutputHashParitySamples}/${parityTotals.pairedSamples} across ${rows.length - parityTotals.routesWithAnyRawHashMismatch}/${rows.length} fully hash-matching routes. Per-route parity counts are in the final CSV columns. Successful output payloads were not retained, so hash mismatches cannot be normalized or attributed conclusively; temporary-root path embedding is plausible but unverified.`,
    "",
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...markdownRows,
    "",
  ].join("\n");
  return { csv, markdown };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${usage}\n`);
    return;
  }
  if (options.before === options.after) {
    throw new Error("Before and after inputs must be different files.");
  }
  const [beforeRun, afterRun] = await Promise.all([
    readRun(options.before, "Before"),
    readRun(options.after, "After"),
  ]);
  if (beforeRun.fixtureHash !== afterRun.fixtureHash) {
    throw new Error("Before and after fixture dataset hashes do not match.");
  }
  const beforeCases = validateCases(beforeRun, "Before", options.repetitions);
  const afterCases = validateCases(afterRun, "After", options.repetitions);
  const beforeIds = [...beforeCases.keys()].sort();
  const afterIds = [...afterCases.keys()].sort();
  if (
    beforeIds.length !== afterIds.length ||
    beforeIds.some((id, index) => id !== afterIds[index])
  ) {
    throw new Error("Before and after route ID sets do not match.");
  }

  const rows = beforeIds.map((id) => {
    const before = beforeCases.get(id);
    const after = afterCases.get(id);
    if (
      before.family !== after.family ||
      before.invocation !== after.invocation ||
      before.expectedExitCode !== after.expectedExitCode
    ) {
      throw new Error(`Route metadata differs between runs for "${id}".`);
    }
    const beforeSamplesByKey = new Map(before.samples.map((sample) => [
      `${sample.warmup ? "warmup" : "measured"}:${sample.iteration}`,
      sample,
    ]));
    const afterSamplesByKey = new Map(after.samples.map((sample) => [
      `${sample.warmup ? "warmup" : "measured"}:${sample.iteration}`,
      sample,
    ]));
    if (
      beforeSamplesByKey.size !== afterSamplesByKey.size ||
      [...beforeSamplesByKey.keys()].some((key) => !afterSamplesByKey.has(key))
    ) {
      throw new Error(`Paired sample sets differ between runs for "${id}".`);
    }
    let exitStatusParitySamples = 0;
    let stdoutBytesParitySamples = 0;
    let stderrBytesParitySamples = 0;
    let stdoutHashParitySamples = 0;
    let stderrHashParitySamples = 0;
    let rawOutputHashParitySamples = 0;
    for (const [key, beforeSample] of beforeSamplesByKey) {
      const afterSample = afterSamplesByKey.get(key);
      if (beforeSample.exitCode === afterSample.exitCode) exitStatusParitySamples += 1;
      if (beforeSample.stdoutBytes === afterSample.stdoutBytes) stdoutBytesParitySamples += 1;
      if (beforeSample.stderrBytes === afterSample.stderrBytes) stderrBytesParitySamples += 1;
      if (beforeSample.stdoutSha256 === afterSample.stdoutSha256) stdoutHashParitySamples += 1;
      if (beforeSample.stderrSha256 === afterSample.stderrSha256) stderrHashParitySamples += 1;
      if (beforeSample.stdoutSha256 === afterSample.stdoutSha256 &&
          beforeSample.stderrSha256 === afterSample.stderrSha256) {
        rawOutputHashParitySamples += 1;
      }
    }
    const beforeMedianMs = median(before.measuredMs);
    const afterMedianMs = median(after.measuredMs);
    const deltaMs = afterMedianMs - beforeMedianMs;
    return {
      id,
      family: before.family,
      invocation: before.invocation,
      expectedExitCode: before.expectedExitCode,
      beforeSamples: before.measuredMs.length,
      afterSamples: after.measuredMs.length,
      beforeMedianMs,
      afterMedianMs,
      deltaMs,
      changePercent: beforeMedianMs === 0 ? null : (deltaMs / beforeMedianMs) * 100,
      speedupNx: afterMedianMs === 0 ? null : beforeMedianMs / afterMedianMs,
      pairedSamples: beforeSamplesByKey.size,
      exitStatusParitySamples,
      stdoutBytesParitySamples,
      stderrBytesParitySamples,
      stdoutHashParitySamples,
      stderrHashParitySamples,
      rawOutputHashParitySamples,
    };
  });
  const { csv, markdown } = renderReport(
    rows,
    beforeRun,
    afterRun,
    options.repetitions,
  );
  await mkdir(options.outputDir, { recursive: true });
  await Promise.all([
    writeFile(resolve(options.outputDir, "workflow-cli-comparison.md"), markdown),
    writeFile(resolve(options.outputDir, "workflow-cli-comparison.csv"), csv),
  ]);
  process.stdout.write(`Wrote comparison for ${rows.length} routes (Markdown and CSV).\n`);
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${usage}\n`);
  process.exitCode = 1;
}
