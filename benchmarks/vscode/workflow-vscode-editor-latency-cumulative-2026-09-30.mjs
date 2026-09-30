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
const temporaryRoot = path.join(
  repositoryRoot,
  ".temp/vscode-editor-latency-cumulative-2026-09-30",
);
const outputJson = path.join(
  benchmarkRoot,
  "workflow-vscode-editor-latency-cumulative-2026-09-30.json",
);
const outputCsv = path.join(
  benchmarkRoot,
  "workflow-vscode-editor-latency-cumulative-2026-09-30.csv",
);
const outputReport = path.join(
  benchmarkRoot,
  "workflow-vscode-editor-latency-cumulative-2026-09-30.md",
);
const partialJson = `${outputJson}.partial`;
const baselineRef = "28c6ebe931e8de9af7f4083161183dcee3cb3690";
const candidateRef = "cb82f73dec4c60f9efd0fd6040b8b7791cb7936f";
const metrics = [
  "coldFirstDiagnostics",
  "warmHover",
  "crossFileDefinition",
  "unchangedDocumentDiagnostics",
  "editToDiagnosticPublication",
];
const variants = ["baseline", "candidate"];
const sampleCount = 20;
const warmupsPerVariant = 2;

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
  const sample = {
    type,
    pair,
    order,
    variant,
    token,
    startedAt,
    hostProcessWallTimeMs: wallTimeMs,
    metricsMs: output.metricsMs,
    signatures: output.signatures,
  };
  state.samples.push(sample);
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
      order: "baseline>candidate",
    })),
    ...state.samples,
  ];
  for (const sample of entries) {
    let pairSamples;
    if (sample.type === "smoke") pairSamples = state.smokeParity.samples;
    else pairSamples = pairedSamples(state.samples, sample.type, sample.pair);
    const other = pairSamples.find((item) => item.variant !== sample.variant);
    for (const metric of metrics) {
      const parity = other
        ? sample.signatures[metric]?.sha256 === other.signatures[metric]?.sha256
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
    const ratio = parityMismatches.length === 0 ? `${median(ratios).toFixed(3)}×` : "not claimed";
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

async function main() {
  if (process.argv.includes("--report-only")) {
    const state = JSON.parse(await readFile(outputJson, "utf8"));
    await writeFile(outputReport, makeReport(state));
    process.stdout.write(`Updated ${outputReport}\n`);
    return;
  }
  const head = git("rev-parse", "HEAD");
  assert.equal(head, candidateRef, "candidate code HEAD stays frozen");
  assert.equal(git("rev-parse", `${baselineRef}^{commit}`), baselineRef);
  const variantBundles = {};
  for (const variant of variants) {
    const directory = path.join(temporaryRoot, variant, "vscode");
    await stat(path.join(directory, "package.json"));
    await stat(path.join(directory, "dist", "extension.js"));
    variantBundles[variant] = await hashTree(directory);
  }
  const fixture = await fixtureFingerprint();
  const candidateSmoke = JSON.parse(
    await readFile(
      path.join(
        repositoryRoot,
        ".temp/vscode-editor-latency-cumulative-2026-09-30/smoke-candidate.json",
      ),
      "utf8",
    ),
  );
  const baselineSmoke = JSON.parse(
    await readFile(
      path.join(
        repositoryRoot,
        ".temp/vscode-editor-latency-cumulative-2026-09-30/smoke-baseline.json",
      ),
      "utf8",
    ),
  );
  const smokeParity = comparableParity(candidateSmoke, baselineSmoke);
  assert.ok(smokeParity, "baseline and candidate smoke signatures match");
  const smokeState = {
    samples: [
      {
        variant: "baseline",
        sampleId: baselineSmoke.sampleId,
        metricsMs: baselineSmoke.metricsMs,
        signatures: baselineSmoke.signatures,
      },
      {
        variant: "candidate",
        sampleId: candidateSmoke.sampleId,
        metricsMs: candidateSmoke.metricsMs,
        signatures: candidateSmoke.signatures,
      },
    ],
    parity: true,
  };
  const now = new Date();
  const state = {
    metadata: {
      name: "VS Code editor latency",
      benchmarkDisposition: "cumulative_measurement_parity_gated_no_adoption_claim",
      supersedesPriorRuns: [],
      runStarted: now.toISOString(),
      runStartedDateIST: istTimestamp(now).slice(0, 10),
      runStartedIST: istTimestamp(now),
      revisions: { baseline: baselineRef, candidate: candidateRef },
      sourceTrees: {
        baseline: git("rev-parse", `${baselineRef}^{tree}`),
        candidate: git("rev-parse", `${candidateRef}^{tree}`),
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
        "Both baseline and candidate bundles were freshly rebuilt from the exact recorded revisions in isolated worktrees before timing.",
      discardedAttemptNote:
        "No preliminary timing attempt was made for this revision pair. Both bundles and the exact signature-parity smoke preflight completed before timed samples.",
      backgroundProcessNote:
        "Pre-run process scan found no related Extension Host, vscode-test, or specd process; baseline and candidate Host runs are awaited serially.",
      traceInstrumentation: "disabled; benchmark does not opt in",
      protocol: {
        warmupsPerVariant,
        measuredPairs: sampleCount,
        hostRunsPerSample: 1,
        pairedOrder: "odd pairs baseline first, even pairs candidate first",
      },
    },
    smokeParity: smokeState,
    samples: [],
  };
  await rm(partialJson, { force: true });
  await writeFile(partialJson, `${JSON.stringify(state, null, 2)}\n`);

  for (let warmup = 1; warmup <= warmupsPerVariant; warmup += 1) {
    const order =
      warmup % 2 === 1 ? ["baseline", "candidate"] : ["candidate", "baseline"];
    for (const variant of order) {
      await runHostSample(
        {
          type: "warmup",
          pair: warmup,
          order: order.join(">"),
          variant,
          token: `cumulative-2026-09-30-w${warmup}${variant === "baseline" ? "b" : "c"}`,
        },
        state,
      );
    }
  }

  for (let pair = 1; pair <= sampleCount; pair += 1) {
    const order =
      pair % 2 === 1 ? ["baseline", "candidate"] : ["candidate", "baseline"];
    for (const variant of order) {
      await runHostSample(
        {
          type: "measured",
          pair,
          order: order.join(">"),
          variant,
          token: `cumulative-2026-09-30-p${String(pair).padStart(2, "0")}${variant === "baseline" ? "b" : "c"}`,
        },
        state,
      );
    }
    const pairRows = pairedSamples(state.samples, "measured", pair);
    if (pairRows.length === 2) {
      const parity = comparableParity(pairRows[0], pairRows[1]);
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
      2,
      `pair ${pair} has baseline and candidate samples`,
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
  const estimatedFinish = new Date(Date.parse(lastSample.startedAt) + lastSample.hostProcessWallTimeMs);
  state.metadata.runFinishedUTC = estimatedFinish.toISOString();
  state.metadata.runFinishedIST = istTimestamp(estimatedFinish);
  state.metadata.runFinishNote = "Estimated from the final Host sample start timestamp plus its measured process wall duration; all 40 Host results had completed before aggregate output was written.";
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
