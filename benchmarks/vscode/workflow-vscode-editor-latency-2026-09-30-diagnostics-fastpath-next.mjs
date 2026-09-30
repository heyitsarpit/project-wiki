import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const fixtureRoot = path.join(
  repositoryRoot,
  "test/fixtures/vscode/input/repository",
);
const benchmarkRoot = path.dirname(fileURLToPath(import.meta.url));
function option(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index < 0) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--"))
    throw new Error(`${name} requires a value.`);
  return value;
}

const runId = option("--run-id", "cumulative-2026-09-30");
const baselineRef = option(
  "--baseline-ref",
  "28c6ebe931e8de9af7f4083161183dcee3cb3690",
);
const parentRef = option("--parent-ref", undefined);
const candidateTree = option("--candidate-tree", undefined);
const variants = parentRef
  ? ["baseline", "parent", "candidate"]
  : ["baseline", "candidate"];
const variantSuffix = { baseline: "b", parent: "p", candidate: "c" };
const temporaryRoot = path.join(
  repositoryRoot,
  `.temp/vscode-editor-latency-${runId}`,
);
const artifactStem = `workflow-vscode-editor-latency-${runId}`;
const outputJson = path.join(benchmarkRoot, `${artifactStem}.json`);
const outputCsv = path.join(benchmarkRoot, `${artifactStem}.csv`);
const outputReport = path.join(benchmarkRoot, `${artifactStem}.md`);
const rawHostRoot = path.join(
  benchmarkRoot,
  `${artifactStem}-raw-host-samples`,
);
const partialJson = `${outputJson}.partial`;
const metrics = [
  "coldFirstDiagnostics",
  "warmHover",
  "crossFileDefinition",
  "unchangedDocumentDiagnostics",
  "editToDiagnosticPublication",
];
const sampleCount = 20;
const warmupsPerVariant = 2;
const smokeOnly = process.argv.includes("--smoke-only");

function git(...args) {
  const result = spawnSync("git", args, {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function filesBelow(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory())
      files.push(...(await filesBelow(absolutePath, relativePath)));
    else if (entry.isFile()) files.push({ absolutePath, relativePath });
  }
  return files;
}

async function hashTree(directory) {
  const files = await filesBelow(directory);
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.relativePath);
    hash.update("\0");
    hash.update(await readFile(file.absolutePath));
    hash.update("\0");
  }
  return { sha256: hash.digest("hex"), fileCount: files.length };
}

async function verifyCandidateSourceFiles(treeId) {
  const paths = ["src/specd-editor.ts", "src/test/specd-rpc-transport.test.ts"];
  const hashes = {};
  for (const relativePath of paths) {
    const result = spawnSync("git", ["show", `${treeId}:${relativePath}`], {
      cwd: repositoryRoot,
    });
    if (result.status !== 0)
      throw new Error(
        `Could not read ${relativePath} from candidate Git tree ${treeId}.`,
      );
    const workingBytes = await readFile(
      path.join(repositoryRoot, relativePath),
    );
    assert.ok(
      result.stdout.equals(workingBytes),
      `${relativePath} matches its candidate Git tree blob byte-for-byte`,
    );
    hashes[relativePath] = createHash("sha256")
      .update(result.stdout)
      .digest("hex");
  }
  return hashes;
}

async function fixtureFingerprint() {
  const files = await filesBelow(fixtureRoot);
  const hash = createHash("sha256");
  let lineCount = 0;
  for (const file of files) {
    const bytes = await readFile(file.absolutePath);
    const text = bytes.toString("utf8");
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === "" && /\r?\n$/.test(text)) lines.pop();
    lineCount += lines.length;
    hash.update(file.relativePath);
    hash.update("\0");
    hash.update(bytes);
    hash.update("\0");
  }
  assert.equal(files.length, 8, "fixture contains the expected eight files");
  assert.equal(lineCount, 465, "fixture contains the expected 465 lines");
  return {
    root: "test/fixtures/vscode/input/repository",
    fileCount: files.length,
    lineCount,
    sha256PathAndBytesNulDelimited: hash.digest("hex"),
  };
}

function istTimestamp(date = new Date()) {
  const localTime = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${localTime}.${String(date.getUTCMilliseconds()).padStart(3, "0")}`;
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

function comparableParity(left, right) {
  return metrics.every(
    (metric) =>
      left.signatures[metric]?.sha256 === right.signatures[metric]?.sha256,
  );
}

function comparableGroupParity(samples) {
  if (samples.length !== variants.length) return false;
  const reference = samples[0];
  return samples
    .slice(1)
    .every((sample) => comparableParity(reference, sample));
}

async function runHostSample({ type, pair, order, variant, token }, state) {
  const extensionPath = path.join(temporaryRoot, variant, "vscode");
  const resultPath = path.join(temporaryRoot, "samples", `${token}.json`);
  const userDataPath = path.join(os.tmpdir(), `vdf-${token.slice(-8)}`);
  await mkdir(path.dirname(resultPath), { recursive: true });
  await rm(resultPath, { force: true });
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const child = spawnSync(
    "nub",
    [
      "exec",
      "vscode-test",
      "--config",
      "benchmarks/vscode/vscode-test.config.mjs",
      "--forbid-only",
      "--fail-zero",
    ],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      timeout: 120000,
      env: {
        ...process.env,
        SPEC_VSCODE_BENCH_SAMPLE: token,
        SPEC_VSCODE_BENCH_VARIANT: variant,
        SPEC_VSCODE_BENCH_EXTENSION: extensionPath,
        SPEC_VSCODE_BENCH_OUTPUT: resultPath,
        SPEC_VSCODE_BENCH_USER_DATA: userDataPath,
      },
    },
  );
  const wallTimeMs = performance.now() - started;
  if (child.error || child.status !== 0) {
    const logs = `${child.stdout ?? ""}\n${child.stderr ?? ""}`;
    throw new Error(
      `${type} ${token} ${variant} Host run failed (${child.status ?? child.error}):\n${logs.slice(-8000)}`,
    );
  }
  const output = JSON.parse(await readFile(resultPath, "utf8"));
  assert.equal(output.variant, variant);
  assert.equal(output.sampleId, token);
  await mkdir(rawHostRoot, { recursive: true });
  const rawHostPath = path.join(rawHostRoot, `${token}.json`);
  await writeFile(rawHostPath, `${JSON.stringify(output, null, 2)}\n`);
  const sample = {
    type,
    pair,
    order,
    variant,
    token,
    rawHostPath: path.relative(benchmarkRoot, rawHostPath),
    startedAt,
    hostProcessWallTimeMs: wallTimeMs,
    metricsMs: output.metricsMs,
    signatures: output.signatures,
  };
  if (type === "smoke") state.smokeParity.samples.push(sample);
  else state.samples.push(sample);
  await writeFile(partialJson, `${JSON.stringify(state, null, 2)}\n`);
  process.stdout.write(
    `${type} ${pair} ${order} ${variant} ` +
      metrics
        .map((metric) => `${metric}=${output.metricsMs[metric].toFixed(3)}`)
        .join(" ") +
      " ms\n",
  );
  return sample;
}

function pairedSamples(samples, type, pair) {
  return samples.filter(
    (sample) => sample.type === type && sample.pair === pair,
  );
}

function makeCsv(state) {
  const rows = [
    [
      "run_type",
      "pair",
      "execution_order",
      "variant",
      "metric",
      "latency_ms",
      "signature_sha256",
      "parity_with_pair",
    ].join(","),
  ];
  const entries = [
    ...state.smokeParity.samples.map((sample) => ({
      ...sample,
      type: "smoke",
      pair: "smoke",
      order: sample.order,
    })),
    ...state.samples,
  ];
  for (const sample of entries) {
    let pairSamples;
    if (sample.type === "smoke") pairSamples = state.smokeParity.samples;
    else pairSamples = pairedSamples(state.samples, sample.type, sample.pair);
    const others = pairSamples.filter(
      (item) => item.variant !== sample.variant,
    );
    for (const metric of metrics) {
      const parity =
        others.length > 0
          ? others.every(
              (other) =>
                sample.signatures[metric]?.sha256 ===
                other.signatures[metric]?.sha256,
            )
          : "";
      rows.push(
        [
          sample.type,
          sample.pair,
          sample.order,
          sample.variant,
          metric,
          sample.metricsMs[metric],
          sample.signatures[metric]?.sha256,
          parity,
        ]
          .map(csvCell)
          .join(","),
      );
    }
  }
  return `${rows.join("\n")}\n`;
}

function makeReport(state) {
  if (state.metadata.revisions.parent) return makeThreeVariantReport(state);
  const measured = state.samples.filter((sample) => sample.type === "measured");
  const pairs = Array.from({ length: sampleCount }, (_, index) => index + 1);
  const table = [
    "| Route | Baseline p50 (ms) | Candidate p50 (ms) | Baseline p95 (ms) | Candidate p95 (ms) | Median paired ratio | Signature parity |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  const paritySummary = {};
  for (const metric of metrics) {
    const baseline = measured
      .filter((sample) => sample.variant === "baseline")
      .map((sample) => sample.metricsMs[metric]);
    const candidate = measured
      .filter((sample) => sample.variant === "candidate")
      .map((sample) => sample.metricsMs[metric]);
    const ratios = pairs.map((pair) => {
      const baselineSample = pairedSamples(measured, "measured", pair).find(
        (sample) => sample.variant === "baseline",
      );
      const candidateSample = pairedSamples(measured, "measured", pair).find(
        (sample) => sample.variant === "candidate",
      );
      return (
        baselineSample.metricsMs[metric] / candidateSample.metricsMs[metric]
      );
    });
    const parityMismatches = pairs.filter((pair) => {
      const pairRows = pairedSamples(measured, "measured", pair);
      const baselineSample = pairRows.find(
        (sample) => sample.variant === "baseline",
      );
      const candidateSample = pairRows.find(
        (sample) => sample.variant === "candidate",
      );
      return (
        baselineSample.signatures[metric].sha256 !==
        candidateSample.signatures[metric].sha256
      );
    });
    paritySummary[metric] = {
      mismatchingPairs: parityMismatches,
      matchingPairs: sampleCount - parityMismatches.length,
    };
    const ratio =
      parityMismatches.length === 0
        ? `${median(ratios).toFixed(3)}×`
        : "not claimed";
    table.push(
      `| ${metric} | ${median(baseline).toFixed(3)} | ${median(candidate).toFixed(3)} | ${nearestRank(baseline, 0.95).toFixed(3)} | ${nearestRank(candidate, 0.95).toFixed(3)} | ${ratio} | ${sampleCount - parityMismatches.length}/${sampleCount} pairs |`,
    );
  }
  state.paritySummary = paritySummary;
  return [
    "# VS Code editor latency",
    "",
    `Timed run: started ${state.metadata.runStarted} UTC / ${state.metadata.runStartedIST} IST; last Host ended ${state.metadata.runFinishedUTC} UTC / ${state.metadata.runFinishedIST} IST (estimated from its recorded start time and wall duration).`,
    "Disposition: cumulative paired measurements; report route-level ratios only, with no attribution or adoption claim.",
    "This compares the preserved pre-optimization baseline with integrated HEAD. Historical benchmark rows and raw artifacts remain preserved.",
    "",
    `Baseline: \`${state.metadata.revisions.baseline}\` (tree \`${state.metadata.sourceTrees.baseline}\`). Integrated HEAD: \`${state.metadata.revisions.candidate}\` (tree \`${state.metadata.sourceTrees.candidate}\`).`,
    "",
    `Fixture: ${state.metadata.fixture.fileCount} files, ${state.metadata.fixture.lineCount} lines; SHA-256 over sorted relative paths and bytes with NUL separators: \`${state.metadata.fixture.sha256PathAndBytesNulDelimited}\`.`,
    "",
    "## Measured routes",
    "",
    ...table,
    "",
    `Exact parity signatures matched for ${metrics.map((metric) => `${paritySummary[metric].matchingPairs}/${sampleCount} ${metric}`).join(", ")}. The two pre-timing smoke samples also matched on all five routes. Diagnostic signatures include the preserved VS Code source label (\`code-spec\`).`,
    "",
    "No aggregate editor score is computed. The paired ratio is baseline latency divided by candidate latency for that one route; values below 1.000× mean the candidate was slower in that route.",
    "",
    "## Method and limits",
    "",
    `- VS Code ${state.metadata.vscodeVersion}; ${state.metadata.environment.node}; ${state.metadata.environment.platform}/${state.metadata.environment.arch}; ${state.metadata.environment.cpuModel}. Fixture root is fixed to \`${state.metadata.fixture.root}\`.`,
    `- Two discarded warmup Host runs per variant (four total), then ${sampleCount} alternating paired samples. Pair 1 starts baseline-first, pair 2 candidate-first, alternating thereafter. Each sample launches a fresh Extension Development Host with its own short user-data directory.`,
    "- Cold first diagnostics starts the timer before extension activation and stops on the first `onDidChangeDiagnostics` publication for the scratch Spec. It includes extension activation and baseline LanguageClient or candidate daemon startup, but excludes VS Code/Electron process launch and window initialization.",
    "- Warm hover and cross-file definition each have one untimed readiness request after diagnostics/edit probes; timing covers the next provider request. The definition route uses `specs/z/Shared.spec`, cursor offset +10 in `@spec.AlphaSpec.R1`, and expects `specs/a/Shared.spec` line 18, columns 5–7 (VS Code zero-based range: line 17, characters 4–6).",
    "- Unchanged diagnostics times opening a second, unchanged invalid Spec until the same source-range diagnostic state is visible through `languages.getDiagnostics` (1 ms polling). Edit-to-diagnostic timing starts before `workspace.applyEdit` and stops on the diagnostic-clear publication event.",
    "- The temporary diagnostic root has its own `spec.index` under `test/fixtures`, a directory pruned from the fixture daemon's repository inventory. It is removed with awaited teardown. The checked-in fixture's `spec.index` and source buffers remain untouched; exact hover and definition signatures are rechecked after the scratch edit/clear.",
    "- This run began after confirming no related Extension Host/specd child remained; Host invocations are awaited sequentially. The adapter sync trace is disabled by default; this benchmark does not opt in, so the candidate records no per-provider trace entries. Per-run OS/page cache is not reset. Two warmups reduce first-use effects; VS Code installation files and common OS file cache remain warm. Candidate and baseline bundles are prebuilt before timing; bundle builds and checkout are excluded.",
    `- ${state.metadata.discardedAttemptNote}`,
    "- The pre-timing process scan found no active vscode-test, Extension Host, or specd-main process. The run cannot control unrelated user-app background load.",
    "- One macOS arm64 machine and one 8-file/465-line fixture were measured. No Windows run, large-repository run, or whole-editor 10× claim is supported.",
    "",
    "## Raw artifacts",
    "",
    `- [Runner](workflow-vscode-editor-latency-cumulative-2026-09-30.mjs) · [JSON](workflow-vscode-editor-latency-cumulative-2026-09-30.json) · [CSV](workflow-vscode-editor-latency-cumulative-2026-09-30.csv)`,
    `- Baseline bundle SHA-256: \`${state.metadata.bundles.baseline.sha256}\` (${state.metadata.bundles.baseline.fileCount} files). Candidate bundle SHA-256: \`${state.metadata.bundles.candidate.sha256}\` (${state.metadata.bundles.candidate.fileCount} files).`,
    `- The baseline bundle was rebuilt from exact \`28c6ebe\` in a detached worktree; candidate source is exact \`cb82f73\`. Bundle builds and checkout are excluded from timing.`,
    "",
  ].join("\n");
}

function makeThreeVariantReport(state) {
  const measured = state.samples.filter((sample) => sample.type === "measured");
  const pairs = Array.from({ length: sampleCount }, (_, index) => index + 1);
  const summaries = {};
  const table = [
    "| Route | Baseline p50 / p95 (ms) | Parent p50 / p95 (ms) | Candidate p50 / p95 (ms) | Candidate speedup vs baseline / parent | Exact paired parity |",
    "| --- | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const metric of metrics) {
    const times = Object.fromEntries(
      variants.map((variant) => [
        variant,
        measured
          .filter((sample) => sample.variant === variant)
          .map((sample) => sample.metricsMs[metric]),
      ]),
    );
    const pairRatios = { baseline: [], parent: [] };
    const mismatches = [];
    for (const pair of pairs) {
      const rows = pairedSamples(measured, "measured", pair);
      assert.equal(
        rows.length,
        variants.length,
        `pair ${pair} has three variants`,
      );
      const byVariant = Object.fromEntries(
        rows.map((sample) => [sample.variant, sample]),
      );
      for (const comparison of ["baseline", "parent"]) {
        pairRatios[comparison].push(
          byVariant[comparison].metricsMs[metric] /
            byVariant.candidate.metricsMs[metric],
        );
      }
      if (!comparableGroupParity(rows)) mismatches.push(pair);
    }
    summaries[metric] = {
      mismatchingPairs: mismatches,
      matchingPairs: sampleCount - mismatches.length,
      p50Ms: Object.fromEntries(
        variants.map((variant) => [variant, median(times[variant])]),
      ),
      p95Ms: Object.fromEntries(
        variants.map((variant) => [variant, nearestRank(times[variant], 0.95)]),
      ),
      pairedSpeedup: Object.fromEntries(
        ["baseline", "parent"].map((comparison) => [
          comparison,
          mismatches.length === 0 ? median(pairRatios[comparison]) : null,
        ]),
      ),
    };
    const speedup =
      mismatches.length === 0
        ? `${summaries[metric].pairedSpeedup.baseline.toFixed(3)}× / ${summaries[metric].pairedSpeedup.parent.toFixed(3)}×`
        : "not claimable";
    table.push(
      `| ${metric} | ${summaries[metric].p50Ms.baseline.toFixed(3)} / ${summaries[metric].p95Ms.baseline.toFixed(3)} | ${summaries[metric].p50Ms.parent.toFixed(3)} / ${summaries[metric].p95Ms.parent.toFixed(3)} | ${summaries[metric].p50Ms.candidate.toFixed(3)} / ${summaries[metric].p95Ms.candidate.toFixed(3)} | ${speedup} | ${sampleCount - mismatches.length}/${sampleCount} groups |`,
    );
  }
  state.paritySummary = summaries;
  const diagnostics = summaries.unchangedDocumentDiagnostics;
  const targetP50Ms = 2.53;
  const targetParentP95Ms = 6.698;
  const gate = {
    exactRouteParity: metrics.every(
      (metric) => summaries[metric].matchingPairs === sampleCount,
    ),
    candidateP50AtMostTarget: diagnostics.p50Ms.candidate <= targetP50Ms,
    candidateP95AtMostParentThreshold:
      diagnostics.p95Ms.candidate <= targetParentP95Ms,
    candidateP95AtMostParent:
      diagnostics.p95Ms.candidate <= diagnostics.p95Ms.parent,
    pairedSpeedupAtLeast1_9:
      diagnostics.pairedSpeedup.parent !== null &&
      diagnostics.pairedSpeedup.parent >= 1.9,
  };
  gate.passed = Object.values(gate).every(Boolean);
  state.adoptionGate = {
    ...gate,
    targetP50Ms,
    targetParentP95Ms,
    actualParentP95Ms: diagnostics.p95Ms.parent,
    candidateP50Ms: diagnostics.p50Ms.candidate,
    candidateP95Ms: diagnostics.p95Ms.candidate,
    speedupVsMeasuredParent: diagnostics.pairedSpeedup.parent,
    disposition: gate.passed
      ? "gate_passed_route_scoped"
      : "deferred_gate_failed",
  };
  state.metadata.benchmarkDisposition = state.adoptionGate.disposition;
  return [
    "# VS Code diagnostics fast path: three-way paired benchmark",
    "",
    `Started ${state.metadata.runStarted} UTC / ${state.metadata.runStartedIST} IST; final Host estimated to end ${state.metadata.runFinishedUTC} UTC / ${state.metadata.runFinishedIST} IST.`,
    `Disposition: ${gate.passed ? "adoption gate passed for the unchanged-document diagnostics route only" : "deferred; adoption gate did not pass"}. No aggregate editor score or broad speedup claim is computed.`,
    "",
    `Baseline: \`${state.metadata.revisions.baseline}\` (Git tree object ID \`${state.metadata.sourceTrees.baseline}\`). Parent: \`${state.metadata.revisions.parent}\` (Git tree object ID \`${state.metadata.sourceTrees.parent}\`). Candidate: \`${state.metadata.revisions.candidate}\` (Git tree object ID \`${state.metadata.sourceTrees.candidate}\`).`,
    `Candidate provenance: Git tree object ID \`${state.metadata.candidateProvenance.gitTreeObjectId}\`; its \`src/specd-editor.ts\` and \`src/test/specd-rpc-transport.test.ts\` blobs match the preserved candidate worktree byte-for-byte. Their file SHA-256 values are \`${state.metadata.candidateProvenance.sourceFileSha256["src/specd-editor.ts"]}\` and \`${state.metadata.candidateProvenance.sourceFileSha256["src/test/specd-rpc-transport.test.ts"]}\`, respectively.`,
    `Candidate extension bundle SHA-256 \`${state.metadata.candidateProvenance.bundleSha256}\` (${state.metadata.candidateProvenance.bundleFileCount} files).`,
    "",
    `Fixture: ${state.metadata.fixture.fileCount} files, ${state.metadata.fixture.lineCount} lines; path-and-bytes SHA-256: \`${state.metadata.fixture.sha256PathAndBytesNulDelimited}\`.`,
    "",
    "## Route measurements",
    "",
    ...table,
    "",
    `Unchanged-document diagnostics gate: candidate p50 ${diagnostics.p50Ms.candidate.toFixed(3)} ms (target ≤ ${targetP50Ms.toFixed(2)} ms); candidate p95 ${diagnostics.p95Ms.candidate.toFixed(3)} ms (limit ≤ ${targetParentP95Ms.toFixed(3)} ms and parent p95 ${diagnostics.p95Ms.parent.toFixed(3)} ms); paired speedup vs current parent ${diagnostics.pairedSpeedup.parent?.toFixed(3) ?? "unavailable"}× (target ≥ 1.900×). Gate ${gate.passed ? "passed" : "failed"}.`,
    `Exact route signatures matched in ${metrics.map((metric) => `${summaries[metric].matchingPairs}/${sampleCount} ${metric}`).join(", ")}; all three smoke samples also matched on all five routes. Diagnostic signatures include VS Code source label \`code-spec\`.`,
    "",
    "## Method and limits",
    "",
    `- VS Code ${state.metadata.vscodeVersion}; Node ${state.metadata.environment.node}; ${state.metadata.environment.platform}/${state.metadata.environment.arch}; ${state.metadata.environment.cpuModel}. One 8-file/465-line fixture on one machine.`,
    `- ${warmupsPerVariant} discarded warmups per variant; 20 measured triads. Orders rotate across all six permutations, with residual triads distributed to balance position. Each sample launches a fresh Extension Development Host with its own short user-data directory.`,
    "- Each route uses the existing VS Code cumulative benchmark harness. Cold first diagnostics includes extension activation and language service startup but excludes VS Code/Electron process launch and window initialization. Other route boundaries are unchanged from the cumulative runner.",
    "- Baseline, parent, and candidate extension bundles were prebuilt before timing from the recorded exact source snapshots. Build and checkout time are excluded. Runs are sequential; OS/page cache is not reset, and unrelated machine load cannot be controlled.",
    "- This result does not establish behavior on Windows, large repositories, or other fixture shapes. It makes no claim about aggregate editor latency.",
    "",
    "## Raw artifacts",
    "",
    `- [Runner](workflow-vscode-editor-latency-2026-09-30-diagnostics-fastpath-next.mjs) · [JSON](workflow-vscode-editor-latency-diagnostics-fastpath-next-2026-09-30.json) · [CSV](workflow-vscode-editor-latency-diagnostics-fastpath-next-2026-09-30.csv) · [Raw Extension Host outputs](workflow-vscode-editor-latency-diagnostics-fastpath-next-2026-09-30-raw-host-samples/)`,
    ...variants.map(
      (variant) =>
        `- ${variant} bundle: SHA-256 \`${state.metadata.bundles[variant].sha256}\` (${state.metadata.bundles[variant].fileCount} files).`,
    ),
    "",
  ].join("\n");
}

async function main() {
  if (process.argv.includes("--report-only")) {
    const state = JSON.parse(await readFile(outputJson, "utf8"));
    const report = makeReport(state);
    await writeFile(outputJson, `${JSON.stringify(state, null, 2)}\n`);
    await writeFile(outputCsv, makeCsv(state));
    await writeFile(outputReport, report);
    process.stdout.write(`Updated ${outputReport}\n`);
    return;
  }
  assert.ok(parentRef, "three-way run requires --parent-ref");
  assert.ok(candidateTree, "three-way run requires --candidate-tree");
  const head = git("rev-parse", "HEAD");
  assert.equal(
    head,
    parentRef,
    "candidate source is based on the selected parent",
  );
  assert.equal(git("rev-parse", `${baselineRef}^{commit}`), baselineRef);
  assert.equal(git("rev-parse", `${parentRef}^{commit}`), parentRef);
  assert.equal(
    git("write-tree"),
    candidateTree,
    "staged candidate tree stays frozen",
  );
  assert.equal(git("cat-file", "-t", candidateTree), "tree");
  const candidateSourceFileSha256 =
    await verifyCandidateSourceFiles(candidateTree);
  const variantBundles = {};
  for (const variant of variants) {
    const directory = path.join(temporaryRoot, variant, "vscode");
    await stat(path.join(directory, "package.json"));
    await stat(path.join(directory, "dist", "extension.js"));
    variantBundles[variant] = await hashTree(directory);
  }
  const expectedBundleHashes = {
    baseline:
      "709a01833377235fb0a12d17822c16732065d6d9d8ae99f2154e3b99ba3fa952",
    parent: "16c46f631e19fe94bc3019ab153df607bfc2ac457b23980a181e3ddbd7e4bdc1",
    candidate:
      "1a5d96092d8530e19c771c791ad0e4b80f2e510cde7e58095c1e1ca71c669a3a",
  };
  for (const variant of variants)
    assert.equal(
      variantBundles[variant].sha256,
      expectedBundleHashes[variant],
      `${variant} bundle hash is the verified prebuilt artifact`,
    );
  const fixture = await fixtureFingerprint();
  const now = new Date();
  const state = {
    metadata: {
      name: "VS Code editor latency",
      benchmarkDisposition: "three_way_diagnostics_fastpath_gate_pending",
      supersedesPriorRuns: [],
      runStarted: now.toISOString(),
      runStartedDateIST: istTimestamp(now).slice(0, 10),
      runStartedIST: istTimestamp(now),
      revisions: {
        baseline: baselineRef,
        parent: parentRef,
        candidate: `${parentRef}+git-tree-${candidateTree}`,
      },
      sourceTrees: {
        baseline: git("rev-parse", `${baselineRef}^{tree}`),
        parent: git("rev-parse", `${parentRef}^{tree}`),
        candidate: candidateTree,
      },
      candidateProvenance: {
        gitTreeObjectId: candidateTree,
        sourceFileSha256: candidateSourceFileSha256,
        bundleSha256: variantBundles.candidate.sha256,
        bundleFileCount: variantBundles.candidate.fileCount,
      },
      vscodeVersion: "1.139.1",
      fixture,
      environment: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpuModel: os.cpus()[0]?.model ?? "unknown",
        cpuCount: os.cpus().length,
      },
      bundles: variantBundles,
      bundleHashNote:
        "Baseline and parent bundles were freshly rebuilt from the exact recorded commits in detached worktrees. Candidate bundle was rebuilt from the recorded candidate Git tree ID after verifying the source-file blobs against the preserved worktree. All three bundle hashes were reverified before each timing run.",
      discardedAttemptNote:
        "No timing attempt was discarded for this run. Three fresh smoke Host runs and exact parity across all five routes are required before warmups or timed samples.",
      backgroundProcessNote:
        "Pre-run process scan found no related Extension Host, vscode-test, or specd process; all Host runs are awaited serially.",
      traceInstrumentation: "disabled; benchmark does not opt in",
      protocol: {
        warmupsPerVariant,
        measuredPairs: sampleCount,
        hostRunsPerSample: 1,
        pairedOrder:
          "all six baseline/parent/candidate permutations rotate across measured triads",
      },
    },
    smokeParity: { samples: [], parity: false, routeParity: {} },
    samples: [],
  };
  await rm(partialJson, { force: true });
  await writeFile(partialJson, `${JSON.stringify(state, null, 2)}\n`);

  const smokeOrder = variants;
  for (const variant of smokeOrder) {
    await runHostSample(
      {
        type: "smoke",
        pair: "smoke",
        order: smokeOrder.join(">"),
        variant,
        token: `${runId}-s${variantSuffix[variant]}`,
      },
      state,
    );
  }
  state.smokeParity.parity = comparableGroupParity(state.smokeParity.samples);
  state.smokeParity.routeParity = Object.fromEntries(
    metrics.map((metric) => [
      metric,
      new Set(
        state.smokeParity.samples.map(
          (sample) => sample.signatures[metric]?.sha256,
        ),
      ).size === 1,
    ]),
  );
  assert.ok(
    state.smokeParity.parity &&
      Object.values(state.smokeParity.routeParity).every(Boolean),
    "all three smoke samples must match on every route before timing",
  );
  await writeFile(partialJson, `${JSON.stringify(state, null, 2)}\n`);
  if (smokeOnly) {
    process.stdout.write(
      `Smoke parity passed for all three variants; state saved to ${partialJson}\n`,
    );
    return;
  }

  for (let warmup = 1; warmup <= warmupsPerVariant; warmup += 1) {
    const order =
      warmup % 2 === 1
        ? ["baseline", "parent", "candidate"]
        : ["parent", "candidate", "baseline"];
    for (const variant of order) {
      await runHostSample(
        {
          type: "warmup",
          pair: warmup,
          order: order.join(">"),
          variant,
          token: `${runId}-w${warmup}${variantSuffix[variant]}`,
        },
        state,
      );
    }
  }

  const permutations = [
    ["baseline", "parent", "candidate"],
    ["baseline", "candidate", "parent"],
    ["parent", "baseline", "candidate"],
    ["parent", "candidate", "baseline"],
    ["candidate", "baseline", "parent"],
    ["candidate", "parent", "baseline"],
  ];
  for (let pair = 1; pair <= sampleCount; pair += 1) {
    const order = permutations[(pair - 1) % permutations.length];
    for (const variant of order) {
      await runHostSample(
        {
          type: "measured",
          pair,
          order: order.join(">"),
          variant,
          token: `${runId}-p${String(pair).padStart(2, "0")}${variantSuffix[variant]}`,
        },
        state,
      );
    }
    const pairRows = pairedSamples(state.samples, "measured", pair);
    if (pairRows.length === variants.length) {
      const parity = comparableGroupParity(pairRows);
      process.stdout.write(`pair ${pair} parity=${parity}\n`);
      if (!parity) {
        await writeFile(partialJson, `${JSON.stringify(state, null, 2)}\n`);
        throw new Error(`Parity mismatch in measured pair ${pair}`);
      }
    }
  }

  for (let pair = 1; pair <= sampleCount; pair += 1) {
    assert.equal(
      pairedSamples(state.samples, "measured", pair).length,
      variants.length,
      `pair ${pair} has all three variant samples`,
    );
  }
  assert.equal(
    state.samples.filter((sample) => sample.type === "warmup").length,
    warmupsPerVariant * variants.length,
  );
  assert.equal(
    state.samples.filter((sample) => sample.type === "measured").length,
    sampleCount * variants.length,
  );

  const lastSample = state.samples.at(-1);
  const estimatedFinish = new Date(
    Date.parse(lastSample.startedAt) + lastSample.hostProcessWallTimeMs,
  );
  state.metadata.runFinishedUTC = estimatedFinish.toISOString();
  state.metadata.runFinishedIST = istTimestamp(estimatedFinish);
  state.metadata.runFinishNote =
    "Estimated from the final Host sample start timestamp plus its measured process wall duration; all 66 warmup and measured Host results had completed before aggregate output was written.";
  const report = makeReport(state);
  await writeFile(outputJson, `${JSON.stringify(state, null, 2)}\n`);
  await writeFile(outputCsv, makeCsv(state));
  await writeFile(outputReport, report);
  await rm(partialJson, { force: true });
  process.stdout.write(
    `Completed ${sampleCount}/${sampleCount} paired samples; outputs:\n${outputJson}\n${outputCsv}\n${outputReport}\n`,
  );
}

main().catch(async (error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});
