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
  ".temp/vscode-editor-latency-ownership-recovery",
);
const outputJson = path.join(
  benchmarkRoot,
  "workflow-vscode-editor-latency-2026-09-30-ownership-recovery.json",
);
const outputCsv = path.join(
  benchmarkRoot,
  "workflow-vscode-editor-latency-2026-09-30-ownership-recovery.csv",
);
const outputReport = path.join(
  benchmarkRoot,
  "workflow-vscode-editor-latency-2026-09-30-ownership-recovery.md",
);
const partialJson = `${outputJson}.partial`;
const baselineRef = "cb8bff519674b67d7eca396279710ace201bd2aa";
const candidateRef = "fb7f3658fda45ad20368ca69eb53dd188538456c";
const syncWorkProbe = {
  preFixRevision: "57a30157cb4e3cd866a5fd6cff46cd93008b040c",
  syncScopeFixRevision: "b391776",
  sameRootOpenDocuments: 3,
  providerRequests: 1,
  preFixBufferSyncAttempts: 4,
  candidateBufferSyncAttempts: 1,
  preFixEditorOpenChangeNotifications: 0,
  candidateEditorOpenChangeNotifications: 0,
};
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
  const userDataPath = path.join(
    repositoryRoot,
    `.temp/u-owner-${state.samples.length}${variant === "baseline" ? "b" : "c"}`,
  );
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
    "| Route | Baseline p50 (ms) | Candidate p50 (ms) | Baseline p90 (ms) | Candidate p90 (ms) | Median paired ratio | Signature parity |",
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
    table.push(
      `| ${metric} | ${median(baseline).toFixed(3)} | ${median(candidate).toFixed(3)} | ${nearestRank(baseline, 0.9).toFixed(3)} | ${nearestRank(candidate, 0.9).toFixed(3)} | ${median(ratios).toFixed(3)}× | ${sampleCount - parityMismatches.length}/${sampleCount} pairs |`,
    );
  }
  state.paritySummary = paritySummary;
  return [
    "# VS Code editor latency",
    "",
    `Run started ${state.metadata.runStartedIST} IST on ${state.metadata.runStartedDateIST}.`,
    `Prior trial status: ${state.metadata.supersedesPriorRuns.map(({ prefix, status, reason }) => `\`${prefix}\` (${status}: ${reason})`).join("; ")} Raw JSON/CSV remain preserved separately.`,
    "",
    `Baseline: \`${state.metadata.revisions.baseline}\` (\`${baselineRef.slice(0, 7)}\`). Candidate: \`${state.metadata.revisions.candidate}\` (\`${candidateRef.slice(0, 7)}\`).`,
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
    "## Adapter sync work probe",
    "",
    "A separate untimed Host regression opened `spec.index`, `specs/a/Shared.spec`, and `specs/z/Shared.spec`, then made one warm hover request. The pre-fix candidate (`57a3015`) attempted four buffer syncs (all three open documents plus the requested source again) and sent zero `editor/open` or `editor/change` notifications. The sync-scope fix (`b391776`) attempts one buffer sync for the requested source and also sends zero buffer-sync notifications. The provider still makes its one `editor/hover` request. This is a call-count probe, not a latency route.",
    "",
    "## Method and limits",
    "",
    `- VS Code ${state.metadata.vscodeVersion}; ${state.metadata.environment.node}; ${state.metadata.environment.platform}/${state.metadata.environment.arch}; ${state.metadata.environment.cpuModel}. Fixture root is fixed to \`${state.metadata.fixture.root}\`.`,
    `- Two discarded warmup Host runs per variant (four total), then ${sampleCount} alternating paired samples. Pair 1 starts baseline-first, pair 2 candidate-first, alternating thereafter. Each sample launches a fresh Extension Development Host with its own short user-data directory.`,
    "- Cold first diagnostics starts the timer before extension activation and stops on the first `onDidChangeDiagnostics` publication for the scratch Spec. It includes extension activation and baseline LanguageClient or candidate daemon startup, but excludes VS Code/Electron process launch and window initialization.",
    "- Warm hover and cross-file definition each have one untimed readiness request after diagnostics/edit probes; timing covers the next provider request. The definition route uses `specs/z/Shared.spec`, cursor offset +10 in `@spec.AlphaSpec.R1`, and expects `specs/a/Shared.spec` line 18, columns 5–7 (VS Code zero-based range: line 17, characters 4–6).",
    "- Unchanged diagnostics times opening a second, unchanged invalid Spec until the same source-range diagnostic state is visible through `languages.getDiagnostics` (1 ms polling). Edit-to-diagnostic timing starts before `workspace.applyEdit` and stops on the diagnostic-clear publication event.",
    "- The temporary diagnostic root has its own `spec.index` under `test/fixtures`, a directory pruned from the fixture daemon's repository inventory. It is removed with awaited teardown. The checked-in fixture's `spec.index` and source buffers remain untouched; exact hover and definition signatures are rechecked after the scratch edit/clear.",
    "- This run began after confirming no related Extension Host/specd child remained; prior contaminated PIDs were verified against this worktree and terminated. Host invocations are awaited sequentially. The adapter sync trace is disabled by default; this benchmark does not opt in, so the candidate records no per-provider trace entries. The intermediate trace-instrumented data remains preserved separately. Per-run OS/page cache is not reset. Two warmups reduce first-use effects; VS Code installation files and common OS file cache remain warm. Candidate and baseline bundles are prebuilt before timing; bundle builds and checkout are excluded.",
    "- A pre-existing VS Code LanguageClient server in the primary checkout was observed at the pre-run scan (PID 79934; 0.0% CPU at inspection). It was outside this benchmark workspace and was left untouched. This single-machine run cannot control unrelated user-app background load.",
    "- One macOS arm64 machine and one 8-file/465-line fixture were measured. No Windows run, large-repository run, or whole-editor 10× claim is supported.",
    "",
    "## Raw artifacts",
    "",
    `- [Runner](workflow-vscode-editor-latency-2026-09-30-ownership-recovery.mjs) · [JSON](workflow-vscode-editor-latency-2026-09-30-ownership-recovery.json) · [CSV](workflow-vscode-editor-latency-2026-09-30-ownership-recovery.csv)`,
    `- Baseline bundle SHA-256: \`${state.metadata.bundles.baseline.sha256}\` (${state.metadata.bundles.baseline.fileCount} files). Candidate bundle SHA-256: \`${state.metadata.bundles.candidate.sha256}\` (${state.metadata.bundles.candidate.fileCount} files).`,
    `- The baseline bundle was rebuilt from the exact \`cb8bff5\` revision in a detached worktree. Its measured dist hash is \`${state.metadata.bundles.baseline.sha256}\`; the prior run recorded \`d22d7e283b6e2a552586f33b24719e25c60afd25398b525108471352672fdc9b\`. This report records the bundle actually measured and leaves the prior hash/data unchanged; the hash difference is unresolved.`,
    "",
  ].join("\n");
}

async function main() {
  const head = git("rev-parse", "HEAD");
  assert.equal(head, candidateRef, "candidate code HEAD stays frozen");
  assert.equal(git("branch", "--show-current"), "codex/specd-vscode-adapter");
  assert.equal(git("rev-parse", "cb8bff5^{commit}"), baselineRef);
  const variantBundles = {};
  for (const variant of variants) {
    const directory = path.join(temporaryRoot, variant, "vscode");
    await stat(path.join(directory, "package.json"));
    await stat(path.join(directory, "dist", "extension.js"));
    variantBundles[variant] = await hashTree(path.join(directory, "dist"));
  }
  const fixture = await fixtureFingerprint();
  const candidateSmoke = JSON.parse(
    await readFile(
      path.join(
        repositoryRoot,
        ".temp/vscode-editor-latency-ownership-recovery/smoke-candidate.json",
      ),
      "utf8",
    ),
  );
  const baselineSmoke = JSON.parse(
    await readFile(
      path.join(
        repositoryRoot,
        ".temp/vscode-editor-latency-ownership-recovery/smoke-baseline.json",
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
      supersedesPriorRuns: [
        {
          prefix:
            "workflow-vscode-editor-latency-2026-09-30-sync-scope-untraced",
          status: "superseded",
          reason:
            "The new candidate includes the owned-child recovery repair at fb7f365; the prior data remains valid only for its recorded source revision 3b8272a.",
        },
        {
          prefix: "workflow-vscode-editor-latency-2026-09-30-recovery",
          status: "invalid",
          reason:
            "The 04:47:50 IST timing overlapped an orphan worktree Extension Host/specd child that started at 03:44 IST; PIDs 36593 and 36661 were verified by command line/cwd and terminated before the clean reruns.",
        },
        {
          prefix: "workflow-vscode-editor-latency-2026-09-30-sync-scope",
          status: "invalid",
          reason:
            "An orphaned worktree Extension Host and specd child were alive during timing; PIDs 36593 and 36661 were verified by command line/cwd and terminated before the clean reruns.",
        },
        {
          prefix: "workflow-vscode-editor-latency-2026-09-30-sync-scope-clean",
          status: "superseded",
          reason:
            "The candidate ran with test-only sync tracing enabled, while the baseline had no matching instrumentation.",
        },
      ],
      runStarted: now.toISOString(),
      runStartedDateIST: istTimestamp(now).slice(0, 10),
      runStartedIST: istTimestamp(now),
      revisions: { baseline: baselineRef, candidate: candidateRef },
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
      syncWorkProbe,
      bundleHashNote:
        "Fresh detached-worktree baseline rebuild hash differs from the previous run's staged baseline bundle hash; both hashes are retained without normalization.",
      backgroundProcessNote:
        "Pre-run scan observed the user's pre-existing VS Code LanguageClient process PID 79934 in /Users/arpit/Developer/spec at 0.0% CPU; it was not part of the benchmark and was left untouched.",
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
          token: `owner-w${warmup}${variant === "baseline" ? "b" : "c"}`,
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
          token: `owner-p${String(pair).padStart(2, "0")}${variant === "baseline" ? "b" : "c"}`,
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
