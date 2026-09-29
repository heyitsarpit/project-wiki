import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

import { checkRepositoryWithDiscovery } from "../../dist/checked-repository.js";
import { WorkflowWorkspace } from "../../dist/workflow-workspace.js";

const runnerPath = fileURLToPath(import.meta.url);
const benchmarkDirectory = dirname(runnerPath);
const repositoryRoot = resolve(benchmarkDirectory, "../..");
const fixtureArchive = join(
  benchmarkDirectory,
  "fixtures/workflow-cli-bun-packaging-fixture-2026-09-29.tar.gz",
);
const outputBase = "workflow-specd-core-2026-09-29";
const sampleCount = 20;
const warmupCount = 2;
const candidateCodeFiles = [
  "src/checked-repository.ts",
  "src/repository-discovery.ts",
  "src/repository-graph.ts",
  "src/workflow-workspace-validation.ts",
  "src/workflow-workspace.ts",
  "src/test/workflow-workspace.test.ts",
  "benchmarks/cli/workflow-specd-core-2026-09-29.mjs",
];

function localIstTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = Object.fromEntries(
    parts.map(({ type, value }) => [type, value]),
  );
  return `${value.year}-${value.month}-${value.day} ${value.hour}:${value.minute}:${value.second}`;
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function nearestRank(values, percentile) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(percentile * sorted.length) - 1)];
}

function summarize(samples, baselineKey, candidateKey) {
  const baseline = samples.map((sample) => sample[baselineKey]);
  const candidate = samples.map((sample) => sample[candidateKey]);
  const baselineMedian = median(baseline);
  const candidateMedian = median(candidate);
  return {
    samples: samples.length,
    baselineMedianMs: baselineMedian,
    baselineP95Ms: nearestRank(baseline, 0.95),
    candidateMedianMs: candidateMedian,
    candidateP95Ms: nearestRank(candidate, 0.95),
    rawSpeedup: baselineMedian / candidateMedian,
  };
}

async function createFixtureRoot() {
  const root = await mkdtemp(join(tmpdir(), "workflow-specd-benchmark-"));
  execFileSync("tar", ["-xzf", fixtureArchive, "-C", root], {
    stdio: "ignore",
  });
  return root;
}

async function candidateSourceFingerprint() {
  const hash = createHash("sha256");
  for (const path of candidateCodeFiles) {
    hash.update(path).update("\0");
    hash.update(await readFile(join(repositoryRoot, path))).update("\0");
  }
  return hash.digest("hex");
}

async function capturePairedRun(run) {
  const samples = [];
  for (
    let iteration = 0;
    iteration < warmupCount + sampleCount;
    iteration += 1
  ) {
    const sample = await run(iteration);
    if (iteration >= warmupCount) samples.push(sample);
  }
  return samples;
}

async function measurePair(iteration, baselineRoute, candidateRoute) {
  const measurements = {};
  const routes =
    iteration % 2 === 0 ? ["baseline", "candidate"] : ["candidate", "baseline"];
  for (const route of routes) {
    const start = performance.now();
    measurements[route] = await (route === "baseline"
      ? baselineRoute()
      : candidateRoute());
    measurements[`${route}Ms`] = performance.now() - start;
  }
  return measurements;
}

async function initialIndexRun(iteration) {
  const root = await createFixtureRoot();
  try {
    const {
      baseline,
      baselineMs,
      candidate: workspace,
      candidateMs: workspaceMs,
    } = await measurePair(
      iteration,
      () => checkRepositoryWithDiscovery(root),
      () => WorkflowWorkspace.open(root),
    );
    const snapshotStart = performance.now();
    const snapshot = workspace.snapshot;
    const snapshotMaterializationMs = performance.now() - snapshotStart;
    assert.deepEqual(snapshot.result, baseline.result);
    workspace.close();
    return {
      baselineMs,
      workspaceMs,
      snapshotMaterializationMs,
      parity: true,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function singleFileUpdateRun(iteration) {
  const root = await createFixtureRoot();
  const path = "workflow/plans/BenchPlan.plan";
  const absolute = join(root, path);
  const original = await readFile(absolute, "utf8");
  const workspace = await WorkflowWorkspace.open(root);
  try {
    await writeFile(
      absolute,
      original.replace(
        "High fanout CLI benchmark plan",
        "High fanout CLI benchmark plan updated",
      ),
    );
    const {
      baseline,
      baselineMs,
      candidate: change,
      candidateMs: workspaceMs,
    } = await measurePair(
      iteration,
      () => checkRepositoryWithDiscovery(root),
      () => workspace.updateFiles([path]),
    );
    assert.ok(change);
    const snapshotStart = performance.now();
    const snapshot = workspace.snapshot;
    const snapshotMaterializationMs = performance.now() - snapshotStart;
    assert.deepEqual(snapshot.result, baseline.result);
    assert.deepEqual(change.recomputed.artifactPaths, [path]);
    return {
      baselineMs,
      workspaceMs,
      snapshotMaterializationMs,
      affectedPathCount: change.affectedPaths.length,
      reparsedArtifactCount: change.recomputed.artifactPaths.length,
      revalidatedReferencePathCount: change.recomputed.referencePaths.length,
      parity: true,
    };
  } finally {
    workspace.close();
    await rm(root, { recursive: true, force: true });
  }
}

function generatedSpec(index) {
  const id = String(index).padStart(3, "0");
  return `spec Generated${id}\nstatus proposed\nbasis inferred\nlocation benchmark\nderives_from [@plan.BenchPlan.O1]\n`;
}

async function hundredFileUpdateRun(iteration) {
  const root = await createFixtureRoot();
  const workspace = await WorkflowWorkspace.open(root);
  const paths = Array.from(
    { length: 100 },
    (_, index) => `specs/Generated${String(index + 1).padStart(3, "0")}.spec`,
  );
  try {
    await Promise.all(
      paths.map((path, index) =>
        writeFile(join(root, path), generatedSpec(index + 1)),
      ),
    );
    const {
      baseline,
      baselineMs,
      candidate: change,
      candidateMs: workspaceMs,
    } = await measurePair(
      iteration,
      () => checkRepositoryWithDiscovery(root),
      () => workspace.updateFiles(paths),
    );
    assert.ok(change);
    const snapshotStart = performance.now();
    const snapshot = workspace.snapshot;
    const snapshotMaterializationMs = performance.now() - snapshotStart;
    assert.deepEqual(snapshot.result, baseline.result);
    assert.equal(change.recomputed.artifactPaths.length, 100);
    return {
      baselineMs,
      workspaceMs,
      snapshotMaterializationMs,
      affectedPathCount: change.affectedPaths.length,
      reparsedArtifactCount: change.recomputed.artifactPaths.length,
      revalidatedReferencePathCount: change.recomputed.referencePaths.length,
      parity: true,
    };
  } finally {
    workspace.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function restartRun(iteration) {
  const root = await createFixtureRoot();
  const first = await WorkflowWorkspace.open(root);
  first.close();
  try {
    const {
      baseline,
      baselineMs,
      candidate: restarted,
      candidateMs: restartMs,
    } = await measurePair(
      iteration,
      () => checkRepositoryWithDiscovery(root),
      () => WorkflowWorkspace.open(root),
    );
    const snapshotStart = performance.now();
    const snapshot = restarted.snapshot;
    const snapshotMaterializationMs = performance.now() - snapshotStart;
    assert.deepEqual(snapshot.result, baseline.result);
    restarted.close();
    return {
      baselineMs,
      workspaceMs: restartMs,
      snapshotMaterializationMs,
      parity: true,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function memoryChild() {
  const [, , mode, root] = process.argv;
  if (typeof globalThis.gc !== "function")
    throw new Error("Memory child requires --expose-gc.");
  globalThis.gc();
  const before = process.memoryUsage();
  let owner;
  if (mode === "--memory-workspace") owner = await WorkflowWorkspace.open(root);
  else if (mode === "--memory-check")
    owner = await checkRepositoryWithDiscovery(root);
  else throw new Error(`Unknown memory mode: ${mode}`);
  globalThis.gc();
  const after = process.memoryUsage();
  console.log(
    JSON.stringify({
      beforeHeapUsedBytes: before.heapUsed,
      afterHeapUsedBytes: after.heapUsed,
      retainedHeapBytes: after.heapUsed - before.heapUsed,
      beforeRssBytes: before.rss,
      afterRssBytes: after.rss,
      retainedRssBytes: after.rss - before.rss,
    }),
  );
  owner.close?.();
}

function measureMemory(mode, root) {
  return JSON.parse(
    execFileSync(process.execPath, ["--expose-gc", runnerPath, mode, root], {
      encoding: "utf8",
    }),
  );
}

async function measureMemoryPair() {
  const root = await createFixtureRoot();
  try {
    const baseline = [];
    const workspace = [];
    for (let iteration = 0; iteration < 5; iteration += 1) {
      baseline.push(measureMemory("--memory-check", root));
      workspace.push(measureMemory("--memory-workspace", root));
    }
    return {
      baseline: {
        postIndexHeapMedianBytes: median(
          baseline.map(({ afterHeapUsedBytes }) => afterHeapUsedBytes),
        ),
        postIndexRssMedianBytes: median(
          baseline.map(({ afterRssBytes }) => afterRssBytes),
        ),
        retainedHeapMedianBytes: median(
          baseline.map(({ retainedHeapBytes }) => retainedHeapBytes),
        ),
        retainedRssMedianBytes: median(
          baseline.map(({ retainedRssBytes }) => retainedRssBytes),
        ),
        samples: baseline,
      },
      workspace: {
        postIndexHeapMedianBytes: median(
          workspace.map(({ afterHeapUsedBytes }) => afterHeapUsedBytes),
        ),
        postIndexRssMedianBytes: median(
          workspace.map(({ afterRssBytes }) => afterRssBytes),
        ),
        retainedHeapMedianBytes: median(
          workspace.map(({ retainedHeapBytes }) => retainedHeapBytes),
        ),
        retainedRssMedianBytes: median(
          workspace.map(({ retainedRssBytes }) => retainedRssBytes),
        ),
        samples: workspace,
      },
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function formatMs(value) {
  return `${value.toFixed(3)} ms`;
}

function buildReport(results) {
  const rows = [
    ["Initial index", results.initialIndex],
    ["One-file update", results.singleFileUpdate],
    ["100-file update", results.hundredFileUpdate],
    ["Restart/re-index", results.restart],
  ];
  const details = rows
    .map(([name, data]) => {
      const summary = data.summary;
      return `| ${name} | ${formatMs(summary.baselineMedianMs)} | ${formatMs(summary.candidateMedianMs)} | ${summary.rawSpeedup.toFixed(3)}× | ${summary.samples} |`;
    })
    .join("\n");
  return `# Persistent workspace core benchmark

- Run started (IST): ${results.runStartedAtIst}
- Source commit: \`${results.source.commit}\`
- Candidate source SHA-256: \`${results.source.candidateSha256}\`
- Candidate source files: ${results.source.files.join(", ")}
- Fixture: 69-file CLI benchmark archive, SHA-256 \`${results.fixture.archiveSha256}\`
- Runtime: Node ${results.runtime.node}, ${results.runtime.platform} ${results.runtime.arch}; ${results.runtime.cpu}
- Sampling: ${warmupCount} warmups + ${sampleCount} measured paired samples; candidate-first and baseline-first order alternate; arithmetic median and nearest-rank p95; raw speedup is median baseline ÷ median candidate.
- Parity: every pair compared exact repository check result structures; all ${results.parityPairs} pairs passed.

| Workload | Full one-shot median | Persistent workspace median | Raw speedup | Samples |
| --- | ---: | ---: | ---: | ---: |
${details}

## Additional measurements

- Initial full snapshot materialization median: ${formatMs(results.initialIndex.snapshotMaterializationMedianMs)}; open plus full snapshot median: ${formatMs(results.initialIndex.snapshotInclusiveMedianMs)}.
- One-file update p95: ${formatMs(results.singleFileUpdate.summary.baselineP95Ms)} full check vs ${formatMs(results.singleFileUpdate.summary.candidateP95Ms)} workspace update.
- One-file full snapshot materialization median: ${formatMs(results.singleFileUpdate.snapshotMaterializationMedianMs)}.
- Snapshot method: one lazy full immutable snapshot access timed separately per sample; the reported p50 is the arithmetic median of 20 materialization timings.
- 100-file update p95: ${formatMs(results.hundredFileUpdate.summary.baselineP95Ms)} full check vs ${formatMs(results.hundredFileUpdate.summary.candidateP95Ms)} workspace update.
- 100-file full snapshot materialization median: ${formatMs(results.hundredFileUpdate.snapshotMaterializationMedianMs)}.
- Restart full snapshot materialization median: ${formatMs(results.restart.snapshotMaterializationMedianMs)}; reopen plus full snapshot median: ${formatMs(results.restart.snapshotInclusiveMedianMs)}.
- Post-index process RSS p50: ${results.memory.baseline.postIndexRssMedianBytes} bytes one-shot vs ${results.memory.workspace.postIndexRssMedianBytes} bytes workspace; retained RSS delta p50: ${results.memory.baseline.retainedRssMedianBytes} vs ${results.memory.workspace.retainedRssMedianBytes} bytes.
- Post-index heap p50: ${results.memory.baseline.postIndexHeapMedianBytes} bytes one-shot vs ${results.memory.workspace.postIndexHeapMedianBytes} bytes workspace; retained heap delta p50: ${results.memory.baseline.retainedHeapMedianBytes} vs ${results.memory.workspace.retainedHeapMedianBytes} bytes.

## Limits

- The baseline is the current full one-shot checker on the same fixture and runtime, not a matched pre-optimization 28c6ebe daemon route; these measurements do not establish cumulative 10× speedup.
- Workspace update timing excludes lazy full snapshot materialization; that cost is measured separately. A consumer that requests a full flattened snapshot after every event pays that additional cost.
- Sorted public \`RepositoryDiscovery\` and immutable source-snapshot containers are still materialized on update; parsing and semantic validation are limited to changed files and affected dependents.
- Restart measurement is same-process close/reopen and re-index, not process startup or socket reconnect.
- Memory values are retained deltas over a fresh Node child baseline after forced GC, not total machine or daemon memory under editor load.
`;
}

if (process.argv[2]?.startsWith("--memory-")) {
  await memoryChild();
} else {
  const runStartedAtIst = localIstTimestamp();
  const fixtureBytes = await readFile(fixtureArchive);
  const fixtureArchiveSha256 = createHash("sha256")
    .update(fixtureBytes)
    .digest("hex");
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  }).trim();
  const candidateSha256 = await candidateSourceFingerprint();
  const sampleRoutes = {
    initialIndex: await capturePairedRun(initialIndexRun),
    singleFileUpdate: await capturePairedRun(singleFileUpdateRun),
    hundredFileUpdate: await capturePairedRun(hundredFileUpdateRun),
    restart: await capturePairedRun(restartRun),
  };
  const results = {
    schemaVersion: 1,
    benchmark: "persistent-specd-workspace-core",
    runStartedAtIst,
    source: { commit, candidateSha256, files: candidateCodeFiles },
    fixture: {
      archive: "fixtures/workflow-cli-bun-packaging-fixture-2026-09-29.tar.gz",
      archiveSha256: fixtureArchiveSha256,
      fileCount: 69,
    },
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpu: (await import("node:os")).cpus()[0]?.model ?? "unknown",
    },
    sampling: {
      warmups: warmupCount,
      measuredSamples: sampleCount,
      median: "arithmetic",
      p95: "nearest-rank",
      pairedOrder: "alternating candidate-first and baseline-first",
      memorySamplesPerVariant: 5,
    },
    results: {},
    parityPairs: 0,
    memory: await measureMemoryPair(),
    limits: [],
  };
  for (const [name, samples] of Object.entries(sampleRoutes)) {
    results.parityPairs += samples.filter(({ parity }) => parity).length;
    const baselineKey = "baselineMs";
    const candidateKey = "workspaceMs";
    results.results[name] = {
      summary: summarize(samples, baselineKey, candidateKey),
      snapshotMaterializationMedianMs: median(
        samples.map(
          ({ snapshotMaterializationMs }) => snapshotMaterializationMs,
        ),
      ),
      snapshotInclusiveMedianMs: median(
        samples.map(
          ({ workspaceMs, snapshotMaterializationMs }) =>
            workspaceMs + snapshotMaterializationMs,
        ),
      ),
      samples,
    };
  }
  await mkdir(benchmarkDirectory, { recursive: true });
  await writeFile(
    join(benchmarkDirectory, `${outputBase}.json`),
    `${JSON.stringify(results, null, 2)}\n`,
  );
  const csvLines = [
    "workload,sample,baseline_ms,workspace_ms,raw_speedup,snapshot_materialization_ms,affected_paths,reparsed_artifacts,revalidated_reference_paths,parity",
  ];
  for (const [name, samples] of Object.entries(sampleRoutes)) {
    for (const [sample, values] of samples.entries()) {
      csvLines.push(
        [
          name,
          sample + 1,
          values.baselineMs,
          values.workspaceMs,
          values.baselineMs / values.workspaceMs,
          values.snapshotMaterializationMs,
          values.affectedPathCount ?? "",
          values.reparsedArtifactCount ?? "",
          values.revalidatedReferencePathCount ?? "",
          values.parity,
        ].join(","),
      );
    }
  }
  await writeFile(
    join(benchmarkDirectory, `${outputBase}.csv`),
    `${csvLines.join("\n")}\n`,
  );
  await writeFile(
    join(benchmarkDirectory, `${outputBase}.md`),
    buildReport({
      ...results,
      initialIndex: results.results.initialIndex,
      singleFileUpdate: results.results.singleFileUpdate,
      hundredFileUpdate: results.results.hundredFileUpdate,
      restart: results.results.restart,
    }),
  );
  process.stdout.write(
    `${JSON.stringify(
      Object.fromEntries(
        Object.entries(results.results).map(([name, value]) => [
          name,
          value.summary,
        ]),
      ),
      null,
      2,
    )}\n`,
  );
}
