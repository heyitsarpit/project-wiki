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
    revision: run.revision,
    cliEntryHash,
    declaredRepetitions,
    declaredWarmups,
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
      measuredMs: measured.map((sample) => sample.elapsedMs),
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
    "before_samples",
    "after_samples",
    "before_median_ms",
    "after_median_ms",
    "delta_ms",
    "change_percent",
  ];
  const valuesFor = (row) => [
    row.id,
    row.family,
    row.invocation,
    row.beforeSamples,
    row.afterSamples,
    formatNumber(row.beforeMedianMs),
    formatNumber(row.afterMedianMs),
    formatNumber(row.deltaMs),
    row.changePercent === null ? "n/a" : formatNumber(row.changePercent, 2),
  ];
  const csv = [headers, ...rows.map(valuesFor)]
    .map((line) => line.map(csvCell).join(","))
    .join("\n") + "\n";
  const markdownRows = rows.map((row) => {
    const values = valuesFor(row);
    if (row.changePercent === null) values[8] = "n/a";
    return `| ${values.join(" | ")} |`;
  });
  const markdown = [
    "# Workflow CLI benchmark comparison",
    "",
    `- Fixture dataset SHA-256: \`${beforeRun.fixtureHash}\``,
    `- Source revision before: \`${beforeRun.revision}\``,
    `- Source revision after: \`${afterRun.revision}\``,
    `- CLI entry SHA-256 before / after: \`${beforeRun.cliEntryHash}\` / \`${afterRun.cliEntryHash}\``,
    "- The CLI entry hash covers only the entry module; source revisions identify the source snapshots used for each build.",
    `- Requested measured repetitions per route: ${requestedRepetitions}`,
    "- Medians use all successful measured `elapsedMs` samples; warmups are excluded.",
    "- Delta is after minus before; percent change is delta divided by before. Negative values mean lower elapsed time after the change.",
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
      before.invocation !== after.invocation
    ) {
      throw new Error(`Route metadata differs between runs for "${id}".`);
    }
    const beforeMedianMs = median(before.measuredMs);
    const afterMedianMs = median(after.measuredMs);
    const deltaMs = afterMedianMs - beforeMedianMs;
    return {
      id,
      family: before.family,
      invocation: before.invocation,
      beforeSamples: before.measuredMs.length,
      afterSamples: after.measuredMs.length,
      beforeMedianMs,
      afterMedianMs,
      deltaMs,
      changePercent: beforeMedianMs === 0 ? null : (deltaMs / beforeMedianMs) * 100,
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
