#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "../../..");
const entryEnvironmentKey = "CODEX_STARTUP_PROFILE_ENTRY";
const profileMarker = "CODEX_STARTUP_PROFILE_RESULT=";
const defaultBeforeRoot = "/Users/arpit/.codex/worktrees/analysis-path/spec";
const defaultOutputPath = join(
  repositoryRoot,
  "benchmarks/cli/raw/workflow-cli-fast-path.json",
);
const defaultFindingsPath = join(
  repositoryRoot,
  "benchmarks/cli/raw/workflow-cli-fast-path-findings.md",
);
const expectedPackedEntries = {
  "28c6ebe": "9f55948e0636faa2d6b42297a52bbaa2fd77de90f05841acd6928b3c7a5bf268",
  dff0a03: "7a03075b8bc00365a964fa0803f648828cd5197c0fbfbb3842ff34a475e8c03d",
};

const cases = [
  {
    id: "node-empty",
    label: "Node empty process",
    description: "Starts Node and exits without importing application modules.",
    argv: () => ["-e", ""],
  },
  {
    id: "effect-root-import",
    label: "Effect root import",
    description: "Starts Node and dynamically imports the Effect package root.",
    argv: () => ["--input-type=module", "-e", "await import('effect')"],
  },
  {
    id: "packed-cli-import-only",
    label: "Packed CLI import only",
    description:
      "Starts Node and imports the packed CLI entry without invoking its main guard.",
    argv: () => [
      "--input-type=module",
      "-e",
      "import { pathToFileURL } from 'node:url'; await import(pathToFileURL(process.env.CODEX_STARTUP_PROFILE_ENTRY).href)",
    ],
    importsPackedEntry: true,
  },
  {
    id: "in-process-version",
    label: "In-process runWorkflowCli --version",
    description:
      "Imports the packed entry, then calls its exported runWorkflowCli API in that process.",
    argv: () => [
      "--input-type=module",
      "-e",
      [
        "import { performance } from 'node:perf_hooks';",
        "import { pathToFileURL } from 'node:url';",
        "import { writeSync } from 'node:fs';",
        "const mod = await import(pathToFileURL(process.env.CODEX_STARTUP_PROFILE_ENTRY).href);",
        "if (typeof mod.runWorkflowCli !== 'function') throw new Error('Packed CLI does not export runWorkflowCli.');",
        "const firstStarted = performance.now();",
        "const firstExitCode = await mod.runWorkflowCli(['--version']);",
        "const firstRunWorkflowCliMs = performance.now() - firstStarted;",
        "const started = performance.now();",
        "const exitCode = await mod.runWorkflowCli(['--version']);",
        "const runWorkflowCliMs = performance.now() - started;",
        "writeSync(3, 'CODEX_STARTUP_PROFILE_RESULT=' + JSON.stringify({ firstRunWorkflowCliMs, runWorkflowCliMs, firstExitCode, exitCode }) + '\\n');",
        "process.exitCode = exitCode;",
      ].join("\n"),
    ],
    importsPackedEntry: true,
    readsProfileFd: true,
  },
  {
    id: "packaged-version",
    label: "Packaged CLI --version",
    description: "Starts Node with the packed executable entry and --version.",
    argv: (entry) => [entry, "--version"],
    directEntry: true,
  },
  {
    id: "packaged-help",
    label: "Packaged CLI --help",
    description: "Starts Node with the packed executable entry and --help.",
    argv: (entry) => [entry, "--help"],
    directEntry: true,
  },
];

function usage() {
  return [
    "Usage:",
    "  node scripts/bench/cli/profile-workflow-cli-startup.mjs",
    "    --before-root <worktree> [--before-revision <revision>]",
    "    --after-root <worktree> [--after-revision <revision>]",
    "    [--before-entry <packed-cli.mjs>] [--after-entry <packed-cli.mjs>]",
    "    [--cwd <shared-working-directory>] [--samples <n>] [--warmups <n>]",
    "    [--output <json-file>] [--findings <markdown-file>]",
    "",
    "Measures process-cold Node startup stages using packed CLI entries.",
  ].join("\n");
}

function positiveInteger(value, name, maximum = 500) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${name} must be an integer from 1 through ${maximum}.`);
  }
  return parsed;
}

function parseArgs(args) {
  const options = {
    beforeRoot: defaultBeforeRoot,
    beforeRevision: "28c6ebe",
    afterRoot: repositoryRoot,
    afterRevision: "dff0a03",
    beforeEntry: undefined,
    afterEntry: undefined,
    cwd: repositoryRoot,
    samples: 30,
    warmups: 1,
    output: defaultOutputPath,
    findings: defaultFindingsPath,
    timeoutMs: 30_000,
  };
  const values = new Map([
    ["--before-root", "beforeRoot"],
    ["--before-revision", "beforeRevision"],
    ["--after-root", "afterRoot"],
    ["--after-revision", "afterRevision"],
    ["--before-entry", "beforeEntry"],
    ["--after-entry", "afterEntry"],
    ["--cwd", "cwd"],
    ["--samples", "samples"],
    ["--warmups", "warmups"],
    ["--output", "output"],
    ["--findings", "findings"],
    ["--timeout-ms", "timeoutMs"],
  ]);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    const key = values.get(arg);
    if (!key) throw new Error(`Unknown argument: ${arg}`);
    const value = args[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error(`${arg} requires a value.`);
    options[key] = value;
    index += 1;
  }
  if (options.help) return options;
  if (
    typeof options.beforeRoot !== "string" ||
    options.beforeRoot.length === 0
  ) {
    throw new Error("--before-root is required.");
  }
  if (typeof options.afterRoot !== "string" || options.afterRoot.length === 0) {
    throw new Error("--after-root is required.");
  }
  options.beforeRoot = resolve(options.beforeRoot);
  options.afterRoot = resolve(options.afterRoot);
  options.cwd = resolve(options.cwd);
  if (options.beforeEntry !== undefined) {
    options.beforeEntry = resolve(options.beforeRoot, options.beforeEntry);
  }
  if (options.afterEntry !== undefined) {
    options.afterEntry = resolve(options.afterRoot, options.afterEntry);
  }
  options.samples = positiveInteger(options.samples, "--samples");
  options.warmups = positiveInteger(options.warmups, "--warmups");
  options.timeoutMs = positiveInteger(
    options.timeoutMs,
    "--timeout-ms",
    300_000,
  );
  options.output = resolve(options.output);
  options.findings = resolve(options.findings);
  return options;
}

async function packageWorkflowEntry(root) {
  const manifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  const packageBin =
    typeof manifest.bin === "string"
      ? manifest.bin
      : (manifest.bin?.wk ?? manifest.bin?.workflow);
  if (typeof packageBin !== "string" || packageBin.length === 0) {
    throw new Error(`${root}/package.json does not define bin.wk.`);
  }
  return resolve(root, packageBin);
}

function packageWorkflowEntryAtRevision(root, revision) {
  const manifestText = runGit(root, ["show", `${revision}:package.json`]);
  const manifest = JSON.parse(manifestText);
  const packageBin =
    typeof manifest.bin === "string"
      ? manifest.bin
      : (manifest.bin?.wk ?? manifest.bin?.workflow);
  if (typeof packageBin !== "string" || packageBin.length === 0) {
    throw new Error(
      `${revision}:package.json in ${root} does not define bin.wk.`,
    );
  }
  return resolve(root, packageBin);
}

function runGit(root, args) {
  const child = spawnSync("git", ["-C", root, ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${root}: ${child.stderr}`);
  }
  return child.stdout.trim();
}

function isAncestor(root, ancestor, descendant) {
  const child = spawnSync(
    "git",
    ["-C", root, "merge-base", "--is-ancestor", ancestor, descendant],
    { cwd: root, stdio: "ignore" },
  );
  if (child.error) throw child.error;
  if (child.status === 0) return true;
  if (child.status === 1) return false;
  throw new Error(
    `git merge-base failed in ${root} with status ${child.status}.`,
  );
}

async function fileSha256(path) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

async function revisionInfo(label, root, expectedRevision, entry) {
  const actualRevision = runGit(root, ["rev-parse", "HEAD"]);
  const packedEntryRevision = runGit(root, [
    "rev-parse",
    `${expectedRevision}^{commit}`,
  ]);
  if (!packedEntryRevision.startsWith(expectedRevision)) {
    throw new Error(
      `${label} revision did not resolve to ${expectedRevision}.`,
    );
  }
  if (!isAncestor(root, packedEntryRevision, actualRevision)) {
    throw new Error(
      `${label} checkout is ${actualRevision}, which is not based on ${expectedRevision}.`,
    );
  }
  const trackedChanges = runGit(root, [
    "status",
    "--porcelain",
    "--untracked-files=no",
  ]);
  const entryHash = await fileSha256(entry);
  const canonicalEntry = await packageWorkflowEntry(root);
  const isCanonicalPackedEntry = resolve(entry) === canonicalEntry;
  const isRevisionPinnedPackedEntry =
    isCanonicalPackedEntry &&
    canonicalEntry ===
      packageWorkflowEntryAtRevision(root, packedEntryRevision);
  const expectedEntryHash = expectedPackedEntries[expectedRevision.slice(0, 7)];
  if (
    isRevisionPinnedPackedEntry &&
    expectedEntryHash !== undefined &&
    entryHash !== expectedEntryHash
  ) {
    throw new Error(
      `${label} packed entry SHA-256 ${entryHash} does not match the recorded ${expectedRevision} artifact ${expectedEntryHash}.`,
    );
  }
  const entryStat = await stat(entry);
  const entrySource = await readFile(entry, "utf8");
  const hasFormatterSelectionMarker = entrySource.includes(
    "validateWorkflowCandidate",
  );
  if (
    isRevisionPinnedPackedEntry &&
    expectedRevision.startsWith("28c6ebe") &&
    hasFormatterSelectionMarker
  ) {
    throw new Error(
      `${label} packed entry contains the dff0a03-only formatter marker.`,
    );
  }
  if (
    isRevisionPinnedPackedEntry &&
    expectedRevision.startsWith("dff0a03") &&
    !hasFormatterSelectionMarker
  ) {
    throw new Error(
      `${label} packed entry is missing the dff0a03 formatter marker.`,
    );
  }
  return {
    label,
    root,
    expectedRevision,
    packedEntryRevision,
    checkoutRevision: actualRevision,
    revision: packedEntryRevision,
    trackedChanges: trackedChanges || null,
    entry,
    isCanonicalPackedEntry,
    isRevisionPinnedPackedEntry,
    entrySha256: entryHash,
    entryBytes: entryStat.size,
    packedEntryEvidence: { hasFormatterSelectionMarker },
  };
}

function hash(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  return Buffer.alloc(0);
}

function parseProfileMetadata(buffer) {
  const text = buffer.toString("utf8").trim();
  if (text.length === 0) return undefined;
  const line = text
    .split(/\r?\n/)
    .find((item) => item.startsWith(profileMarker));
  if (!line) throw new Error(`Unexpected profile metadata on fd 3: ${text}`);
  return JSON.parse(line.slice(profileMarker.length));
}

function childInvocation(testCase, entry) {
  if (testCase.id === "node-empty") {
    return { args: testCase.argv(), entryEnvironment: undefined };
  }
  if (testCase.id === "effect-root-import") {
    return { args: testCase.argv(), entryEnvironment: undefined };
  }
  if (testCase.directEntry) {
    return { args: testCase.argv(entry), entryEnvironment: undefined };
  }
  return { args: testCase.argv(), entryEnvironment: entry };
}

function runSample(testCase, revision, options, sequence) {
  const { args, entryEnvironment } = childInvocation(testCase, revision.entry);
  const environment = { ...process.env };
  delete environment[entryEnvironmentKey];
  if (entryEnvironment) environment[entryEnvironmentKey] = entryEnvironment;
  const started = performance.now();
  const child = spawnSync(process.execPath, args, {
    cwd: options.cwd,
    env: environment,
    encoding: undefined,
    maxBuffer: 32 * 1024 * 1024,
    stdio: testCase.readsProfileFd
      ? ["ignore", "pipe", "pipe", "pipe"]
      : ["ignore", "pipe", "pipe"],
    timeout: options.timeoutMs,
  });
  const elapsedMs = performance.now() - started;
  if (child.error) {
    throw new Error(`${testCase.id} failed to spawn: ${child.error.message}`);
  }
  const stdout = toBuffer(child.stdout);
  const stderr = toBuffer(child.stderr);
  const profileFd = testCase.readsProfileFd
    ? toBuffer(child.output?.[3])
    : Buffer.alloc(0);
  const metadata = testCase.readsProfileFd
    ? parseProfileMetadata(profileFd)
    : undefined;
  return {
    sequence,
    elapsedMs,
    status: child.status,
    signal: child.signal ?? null,
    stdoutBytes: stdout.byteLength,
    stderrBytes: stderr.byteLength,
    stdoutSha256: hash(stdout),
    stderrSha256: hash(stderr),
    ...(metadata?.runWorkflowCliMs === undefined
      ? {}
      : { runWorkflowCliMs: metadata.runWorkflowCliMs }),
    ...(metadata?.firstRunWorkflowCliMs === undefined
      ? {}
      : { firstRunWorkflowCliMs: metadata.firstRunWorkflowCliMs }),
    ...(metadata?.exitCode === undefined
      ? {}
      : { apiExitCode: metadata.exitCode }),
    ...(child.error ? { error: child.error.message } : {}),
    capturedStdout: stdout.toString("utf8"),
    capturedStderr: stderr.toString("utf8"),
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
  const rank = Math.ceil(quantile * sorted.length);
  return sorted[Math.max(0, rank - 1)];
}

function summarizeSamples(samples) {
  const timings = samples.map(({ elapsedMs }) => elapsedMs);
  const runWorkflowCliTimings = samples
    .map((sample) => sample.runWorkflowCliMs)
    .filter((value) => value !== undefined);
  const firstRunWorkflowCliTimings = samples
    .map((sample) => sample.firstRunWorkflowCliMs)
    .filter((value) => value !== undefined);
  const stdoutHashes = [
    ...new Set(samples.map(({ stdoutSha256 }) => stdoutSha256)),
  ];
  const stderrHashes = [
    ...new Set(samples.map(({ stderrSha256 }) => stderrSha256)),
  ];
  const statuses = [...new Set(samples.map(({ status }) => status))];
  return {
    sampleCount: samples.length,
    medianMs: median(timings),
    p95Ms: nearestRank(timings, 0.95),
    ...(runWorkflowCliTimings.length === 0
      ? {}
      : {
          runWorkflowCliMedianMs: median(runWorkflowCliTimings),
          runWorkflowCliP95Ms: nearestRank(runWorkflowCliTimings, 0.95),
          firstRunWorkflowCliMedianMs: median(firstRunWorkflowCliTimings),
          firstRunWorkflowCliP95Ms: nearestRank(
            firstRunWorkflowCliTimings,
            0.95,
          ),
        }),
    statuses,
    distinctStdoutHashes: stdoutHashes.length,
    distinctStderrHashes: stderrHashes.length,
    outputStable: stdoutHashes.length === 1 && stderrHashes.length === 1,
  };
}

function compareOutputSamples(beforeSamples, afterSamples) {
  if (beforeSamples.length !== afterSamples.length) return false;
  return beforeSamples.every((before, index) => {
    const after = afterSamples[index];
    return (
      before.status === after.status &&
      before.stdoutBytes === after.stdoutBytes &&
      before.stderrBytes === after.stderrBytes &&
      before.stdoutSha256 === after.stdoutSha256 &&
      before.stderrSha256 === after.stderrSha256
    );
  });
}

function formatMs(value) {
  return `${value.toFixed(3)} ms`;
}

function speedup(beforeMs, afterMs) {
  return `${(beforeMs / afterMs).toFixed(2)}×`;
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

export function findingsMarkdown(result) {
  const rows = cases.map((testCase) => {
    const before = result.results[testCase.id].before.summary;
    const after = result.results[testCase.id].after.summary;
    const api =
      before.runWorkflowCliMedianMs === undefined
        ? "—"
        : `${formatMs(before.firstRunWorkflowCliMedianMs)} / ${formatMs(before.firstRunWorkflowCliP95Ms)}; ${formatMs(before.runWorkflowCliMedianMs)} / ${formatMs(before.runWorkflowCliP95Ms)} → ${formatMs(after.firstRunWorkflowCliMedianMs)} / ${formatMs(after.firstRunWorkflowCliP95Ms)}; ${formatMs(after.runWorkflowCliMedianMs)} / ${formatMs(after.runWorkflowCliP95Ms)}`;
    return `| ${testCase.label} | ${formatMs(before.medianMs)} / ${formatMs(before.p95Ms)} | ${formatMs(after.medianMs)} / ${formatMs(after.p95Ms)} | ${speedup(before.medianMs, after.medianMs)} | ${api} |`;
  });
  const current = Object.fromEntries(
    Object.entries(result.results).map(([id, sides]) => [
      id,
      sides.after.summary,
    ]),
  );
  const baseline = Object.fromEntries(
    Object.entries(result.results).map(([id, sides]) => [
      id,
      sides.before.summary,
    ]),
  );
  const nodeProcessMedian = current["node-empty"].medianMs;
  const effectImportMedian = current["effect-root-import"].medianMs;
  const packedImportMedian = current["packed-cli-import-only"].medianMs;
  const packagedVersionMedian = current["packaged-version"].medianMs;
  const baselinePackagedVersionMedian = baseline["packaged-version"].medianMs;
  const firstVersionApiMedian =
    current["in-process-version"].firstRunWorkflowCliMedianMs;
  const versionApiMedian = current["in-process-version"].runWorkflowCliMedianMs;
  const tenXTargetMs = baselinePackagedVersionMedian / 10;
  const freshProcessCeiling = baselinePackagedVersionMedian / nodeProcessMedian;
  const amortizedVersionRatio =
    baselinePackagedVersionMedian / versionApiMedian;
  const parity = result.outputParity
    .map(
      ({ id, byteEquivalent }) =>
        `- \`${id}\`: ${byteEquivalent ? "byte-equivalent" : "DIFFERENT"}`,
    )
    .join("\n");
  const helpCapture =
    result.results["packaged-help"].after.capturedOutput.stdout;
  const versionCapture =
    result.results["packaged-version"].after.capturedOutput.stdout;
  const beforeLabel = `${result.revisions.before.packedEntryRevision.slice(0, 7)} / ${basename(result.revisions.before.entry)}`;
  const afterLabel = `${result.revisions.after.packedEntryRevision.slice(0, 7)} / ${basename(result.revisions.after.entry)}`;
  return [
    "# Workflow CLI startup profile",
    "",
    `Measured ${result.parameters.samples} fresh-process samples per case and revision, with ${result.parameters.warmups} warmup per case and revision. Runtime: Node ${result.runtime.node} on ${result.runtime.platform}/${result.runtime.architecture}${result.runtime.cpuModel ? ` (${result.runtime.cpuModel})` : ""}. Shared cwd: \`${result.parameters.cwd}\`.`,
    "",
    `Before: \`${result.revisions.before.packedEntryRevision}\` using entry \`${result.revisions.before.entry}\` (SHA-256 \`${result.revisions.before.entrySha256}\`). After: \`${result.revisions.after.packedEntryRevision}\` using entry \`${result.revisions.after.entry}\` (SHA-256 \`${result.revisions.after.entrySha256}\`).`,
    `The JSON records each checkout revision, tracked changes, entry path, and SHA-256. Each default entry comes from that checkout's \`package.json\` \`bin.wk\`. Revision-pinned artifact hash and formatter-marker checks run only when the selected entry matches both the checkout's package bin and the expected revision's package bin; custom entry overrides remain supported.`,
    "",
    "Each sample launched a new Node process; the Node executable, cwd, environment, stdio mode, warmup count, and case order were held constant. Before/after order alternated within each case by sample index. This measures process-cold startup with filesystem page cache warm after initial samples, not an OS cache-cold launch. P95 uses nearest-rank (sample 29 of 30). Values show median / p95 wall time.",
    "",
    `| Case | ${beforeLabel} median / p95 | ${afterLabel} median / p95 | Speedup | In-process first / warm call, median / p95 |`,
    "|---|---:|---:|---:|---:|",
    ...rows,
    "",
    "## What the measurements isolate",
    "",
    `- Node process launch and exit: ${formatMs(nodeProcessMedian)} median for an empty process. This is the measured floor for a fresh process with the same runtime and invocation model, not pure application work.`,
    `- Effect root import: ${formatMs(effectImportMedian)} total, approximately ${formatMs(effectImportMedian - nodeProcessMedian)} above the empty process.`,
    `- The bootstrap packed entry imports in ${formatMs(packedImportMedian)} median, ${formatMs(packedImportMedian - nodeProcessMedian)} above empty-process startup. The baseline packed entry takes ${formatMs(baseline["packed-cli-import-only"].medianMs)}.`,
    `- In the in-process API case, the first call takes ${formatMs(firstVersionApiMedian)} median from the bootstrap because it performs the lazy Effect and command-graph import. The second call takes ${formatMs(versionApiMedian)} with that graph cached. The baseline imports the command graph before timing the API call, so only the warm-call durations are directly comparable.`,
    `- Fresh-process 10× target for --version: ${formatMs(tenXTargetMs)} (one tenth of the baseline ${formatMs(baselinePackagedVersionMedian)} median). The measured empty-process median is ${formatMs(nodeProcessMedian)}, so the same Node launch model caps fresh-process speedup near ${freshProcessCeiling.toFixed(2)}×; the measured result is below 10×. A resident process or batch protocol can amortize startup; comparing baseline cold startup with the ${formatMs(versionApiMedian)} warm API call suggests an approximately ${amortizedVersionRatio.toFixed(1)}× ratio before protocol overhead.`,
    "",
    "The stage deltas are differences between separately launched cases; they estimate cumulative startup slices rather than instrumented spans. The packed entry is already built JavaScript, so this measures runtime parsing/evaluation and import work, not build-time TypeScript transformation.",
    "",
    "## Output parity",
    "",
    parity,
    "",
    `Packaged version capture: \`${JSON.stringify(versionCapture)}\`. Packaged help: ${Buffer.byteLength(helpCapture)} bytes; SHA-256 \`${hash(Buffer.from(helpCapture))}\`.`,
    "The JSON artifact stores the captured help/version stdout and stderr once per revision/case, plus status and byte/hash evidence for every sample.",
    "",
    "## Reproduction",
    "",
    "```sh",
    `node scripts/bench/cli/profile-workflow-cli-startup.mjs --before-root ${shellQuote(result.revisions.before.root)} --before-revision ${shellQuote(result.revisions.before.expectedRevision)} --after-root ${shellQuote(result.revisions.after.root)} --after-revision ${shellQuote(result.revisions.after.expectedRevision)} --cwd ${shellQuote(result.parameters.cwd)} --samples ${result.parameters.samples} --warmups ${result.parameters.warmups} --output ${shellQuote(result.artifacts.json)} --findings ${shellQuote(result.artifacts.findings)}`,
    "```",
    "",
  ].join("\n");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const before = await revisionInfo(
    "before",
    options.beforeRoot,
    options.beforeRevision,
    options.beforeEntry ?? (await packageWorkflowEntry(options.beforeRoot)),
  );
  const after = await revisionInfo(
    "after",
    options.afterRoot,
    options.afterRevision,
    options.afterEntry ?? (await packageWorkflowEntry(options.afterRoot)),
  );
  const revisions = { before, after };
  const results = Object.fromEntries(
    cases.map(({ id }) => [id, { before: undefined, after: undefined }]),
  );
  const warmupFailures = [];
  let sequence = 0;

  const startedAt = new Date().toISOString();
  // Warm each exact case the same number of times for each revision, in paired order.
  for (let warmupIndex = 0; warmupIndex < options.warmups; warmupIndex += 1) {
    for (const testCase of cases) {
      for (const side of ["before", "after"]) {
        const sample = runSample(
          testCase,
          revisions[side],
          options,
          sequence++,
        );
        if (sample.status !== 0) {
          warmupFailures.push({ caseId: testCase.id, side, sample });
        }
      }
    }
  }

  // Paired fresh-process samples; AB/BA alternation limits order and cache bias.
  for (let sampleIndex = 0; sampleIndex < options.samples; sampleIndex += 1) {
    for (const testCase of cases) {
      const sides =
        sampleIndex % 2 === 0 ? ["before", "after"] : ["after", "before"];
      for (const side of sides) {
        const sample = runSample(
          testCase,
          revisions[side],
          options,
          sequence++,
        );
        results[testCase.id][side] ??= {
          samples: [],
          capturedOutput: undefined,
        };
        const { capturedStdout, capturedStderr, ...sampleRecord } = sample;
        results[testCase.id][side].samples.push(sampleRecord);
        if (results[testCase.id][side].capturedOutput === undefined) {
          results[testCase.id][side].capturedOutput = {
            stdout: capturedStdout,
            stderr: capturedStderr,
          };
        }
      }
    }
  }

  for (const testCase of cases) {
    for (const side of ["before", "after"]) {
      const group = results[testCase.id][side];
      group.summary = summarizeSamples(group.samples);
    }
  }

  const outputParity = [
    "in-process-version",
    "packaged-version",
    "packaged-help",
  ].map((id) => ({
    id,
    byteEquivalent: compareOutputSamples(
      results[id].before.samples,
      results[id].after.samples,
    ),
  }));
  const nonzeroSamples = cases.flatMap((testCase) =>
    ["before", "after"].flatMap((side) =>
      results[testCase.id][side].samples
        .filter(({ status }) => status !== 0)
        .map((sample) => ({ caseId: testCase.id, side, sample })),
    ),
  );
  const unstableOutput = cases.flatMap((testCase) =>
    ["before", "after"]
      .filter((side) => !results[testCase.id][side].summary.outputStable)
      .map((side) => ({ caseId: testCase.id, side })),
  );
  const result = {
    schemaVersion: 1,
    label: "workflow-cli-fast-path-profile-2026-09-29",
    startedAt,
    runtime: {
      node: process.version,
      platform: process.platform,
      architecture: process.arch,
      cpuModel: os.cpus()[0]?.model,
      cpuCount: os.cpus().length,
    },
    parameters: {
      samples: options.samples,
      warmups: options.warmups,
      timeoutMs: options.timeoutMs,
      cwd: options.cwd,
      invocation: "process.execPath with direct argv; no shell wrapper",
      processMode: "fresh Node process per sample",
      stdio:
        "stdin ignored; stdout/stderr captured; fd 3 captures in-process API timing",
      sampleOrder:
        "paired before/after; AB on even sample indices and BA on odd indices for each case",
      note: "Process-cold, not OS-cache-cold; one warmup per case/revision warms filesystem caches.",
    },
    revisions,
    cases: cases.map(({ id, label, description }) => ({
      id,
      label,
      description,
    })),
    results,
    outputParity,
    warmupFailures,
    nonzeroSamples,
    unstableOutput,
    artifacts: {
      json: options.output,
      findings: options.findings,
    },
  };
  result.finishedAt = new Date().toISOString();

  const markdown = findingsMarkdown(result);
  await mkdir(dirname(options.output), { recursive: true });
  await mkdir(dirname(options.findings), { recursive: true });
  await writeFile(
    options.output,
    `${JSON.stringify(result, null, 2)}\n`,
    "utf8",
  );
  await writeFile(options.findings, markdown, "utf8");
  process.stdout.write(
    `Startup profile complete: ${options.samples} samples × ${cases.length} cases × 2 revisions.\n` +
      `JSON: ${options.output}\nFindings: ${options.findings}\n` +
      `Help/version byte parity: ${outputParity.every(({ byteEquivalent }) => byteEquivalent) ? "passed" : "FAILED"}.\n`,
  );
  assert.equal(
    warmupFailures.length,
    0,
    "One or more warmup invocations failed; see JSON artifact.",
  );
  assert.equal(
    nonzeroSamples.length,
    0,
    "One or more measured invocations failed; see JSON artifact.",
  );
  assert.equal(
    unstableOutput.length,
    0,
    "One or more case outputs varied between samples; see JSON artifact.",
  );
  assert.ok(
    outputParity.every(({ byteEquivalent }) => byteEquivalent),
    "Before/after CLI outputs differ; see JSON artifact.",
  );
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
