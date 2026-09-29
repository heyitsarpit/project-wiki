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
  "src/workspace-delta-map.ts",
  "src/workflow-workspace-validation.ts",
  "src/workflow-workspace.ts",
  "src/test/workflow-workspace.test.ts",
  "src/test/workspace-delta-map.test.ts",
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

async function repeatedUpdateRun(iteration) {
  const root = await createFixtureRoot();
  const path = "workflow/plans/BenchPlan.plan";
  const absolute = join(root, path);
  const original = await readFile(absolute, "utf8");
  const workspace = await WorkflowWorkspace.open(root);
  const baselineUpdateMs = [];
  const workspaceUpdateMs = [];
  let baselineTotalMs = 0;
  let workspaceTotalMs = 0;
  let indexMapCompactions = 0;
  let indexMapCompactionEntries = 0;
  let affectedPathCount = 0;
  let reparsedArtifactCount = 0;
  let revalidatedReferencePathCount = 0;
  let lastBaseline;
  try {
    for (let update = 0; update < 65; update += 1) {
      await writeFile(
        absolute,
        original.replace(
          "High fanout CLI benchmark plan",
          `High fanout CLI benchmark plan update ${update + 1}`,
        ),
      );
      const pair = await measurePair(
        iteration + update,
        () => checkRepositoryWithDiscovery(root),
        () => workspace.updateFiles([path]),
      );
      assert.ok(pair.candidate);
      lastBaseline = pair.baseline;
      baselineUpdateMs.push(pair.baselineMs);
      workspaceUpdateMs.push(pair.candidateMs);
      baselineTotalMs += pair.baselineMs;
      workspaceTotalMs += pair.candidateMs;
      indexMapCompactions += pair.candidate.recomputed.indexMapCompactions;
      indexMapCompactionEntries +=
        pair.candidate.recomputed.indexMapCompactionEntries;
      affectedPathCount += pair.candidate.affectedPaths.length;
      reparsedArtifactCount += pair.candidate.recomputed.artifactPaths.length;
      revalidatedReferencePathCount +=
        pair.candidate.recomputed.referencePaths.length;
    }
    const snapshotStart = performance.now();
    const snapshot = workspace.snapshot;
    const snapshotMaterializationMs = performance.now() - snapshotStart;
    assert.deepEqual(snapshot.result, lastBaseline.result);
    return {
      baselineMs: baselineTotalMs,
      workspaceMs: workspaceTotalMs,
      snapshotMaterializationMs,
      affectedPathCount,
      reparsedArtifactCount,
      revalidatedReferencePathCount,
      baselineUpdateMs,
      workspaceUpdateMs,
      updateCount: 65,
      indexMapCompactions,
      indexMapCompactionEntries,
      parityPairs: 1,
      parity: true,
    };
  } finally {
    workspace.close();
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
    ["65 repeated one-file updates", results.repeatedUpdate],
  ];
  const details = rows
    .map(([name, data]) => {
      const summary = data.summary;
      return `- **${name}:** ${formatMs(summary.baselineMedianMs)} → ${formatMs(summary.candidateMedianMs)}; ${summary.rawSpeedup.toFixed(3)}× speedup (${summary.samples} paired samples).`;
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
- Parity: all ${results.parityPairs} recorded one-call/final-sequence comparisons matched exact repository check results. The repeated route also records 65 paired latency timings per sample; its full-result parity comparison is at the end of each 65-update sequence.

## Paired results

${details}

## Additional measurements

- Initial full snapshot materialization median: ${formatMs(results.initialIndex.snapshotMaterializationMedianMs)}; open plus full snapshot median: ${formatMs(results.initialIndex.snapshotInclusiveMedianMs)}.
- One-file update p95: ${formatMs(results.singleFileUpdate.summary.baselineP95Ms)} full check vs ${formatMs(results.singleFileUpdate.summary.candidateP95Ms)} workspace update.
- One-file full snapshot materialization median: ${formatMs(results.singleFileUpdate.snapshotMaterializationMedianMs)}.
- Snapshot method: one lazy full immutable snapshot access timed separately per sample; the reported p50 is the arithmetic median of 20 materialization timings.
- 100-file update p95: ${formatMs(results.hundredFileUpdate.summary.baselineP95Ms)} full check vs ${formatMs(results.hundredFileUpdate.summary.candidateP95Ms)} workspace update.
- 100-file full snapshot materialization median: ${formatMs(results.hundredFileUpdate.snapshotMaterializationMedianMs)}.
- Restart full snapshot materialization median: ${formatMs(results.restart.snapshotMaterializationMedianMs)}; reopen plus full snapshot median: ${formatMs(results.restart.snapshotInclusiveMedianMs)}.
- The repeated-update row compares totals for 65 successive full checks against 65 successive workspace updates. Across ${results.repeatedUpdate.updateCount * results.repeatedUpdate.summary.samples} measured per-update timings, p50/p95 was ${formatMs(results.repeatedUpdate.perUpdateBaselineP50Ms)} / ${formatMs(results.repeatedUpdate.perUpdateBaselineP95Ms)} for full checks and ${formatMs(results.repeatedUpdate.perUpdateWorkspaceP50Ms)} / ${formatMs(results.repeatedUpdate.perUpdateWorkspaceP95Ms)} for workspace updates. The 20 measured sequences performed ${results.repeatedUpdate.indexMapCompactionsMedian} top-level map/set delta compactions and materialized ${results.repeatedUpdate.indexMapCompactionEntriesMedian} entries at p50.
- Post-index process RSS p50: ${results.memory.baseline.postIndexRssMedianBytes} bytes one-shot vs ${results.memory.workspace.postIndexRssMedianBytes} bytes workspace; retained RSS delta p50: ${results.memory.baseline.retainedRssMedianBytes} vs ${results.memory.workspace.retainedRssMedianBytes} bytes.
- Post-index heap p50: ${results.memory.baseline.postIndexHeapMedianBytes} bytes one-shot vs ${results.memory.workspace.postIndexHeapMedianBytes} bytes workspace; retained heap delta p50: ${results.memory.baseline.retainedHeapMedianBytes} vs ${results.memory.workspace.retainedHeapMedianBytes} bytes.

## Limits

- The baseline is the current full one-shot checker on the same fixture and runtime, not a matched pre-optimization 28c6ebe daemon route; these measurements do not establish cumulative 10× speedup.
- Workspace update timing excludes lazy full snapshot materialization; that cost is measured separately. A consumer that requests a full flattened snapshot after every event pays that additional cost.
- Workspace and validation indexes use copy-on-write map/set deltas, avoiding whole-index clones on each update. They materialize after 32 update generations; the 65-update route crosses two compaction boundaries and reports p50/p95 per update plus compaction counts. Sorted public \`RepositoryDiscovery\` arrays are still merged/materialized on update; parsing and semantic validation are limited to changed files and affected dependents.
- Each changed candidate is overlaid into the source snapshot by copying all captured \`contents\` entries and mapping all captured \`files\`; deletes similarly copy the map and filter the file list. This is O(N) source-snapshot work per changed path and is included in the measured update latencies; the 100-file route pays it for each changed path.
- Restart measurement is same-process close/reopen and re-index, not process startup or socket reconnect.
- Memory values are retained deltas over a fresh Node child baseline after forced GC, not total machine or daemon memory under editor load.

## Reproduction

At the measured source commit above, run \`nub run build\` followed by \`node benchmarks/cli/workflow-specd-core-2026-09-29.mjs\` from the repository root. The runner prints one JSON summary to stdout and rewrites \`benchmarks/cli/workflow-specd-core-2026-09-29.json\`, \`.csv\`, and \`.md\`; its source fingerprint is computed from the files listed above. The recorded source commit and fingerprint identify the implementation used for this capture.

## Verification

- At this measured source commit, \`nub run build\` and \`node --test dist/test/workflow-workspace.test.js dist/test/workspace-delta-map.test.js\` passed all 22 tests, including empty Plan/Epic/Spec identity parity, empty Epic ownership, delete/reinsert iteration order, and final full-check parity after the 65-update compaction workload.
- \`node --check benchmarks/cli/workflow-specd-core-2026-09-29.mjs\`, focused formatting checks, and \`git diff --check\` passed. \`nub run lint\` exited 0 with no warnings in changed code; remaining warnings were in unchanged CLI, benchmark, and VS Code files.
- The full \`nub run test\` suite was not rerun after repair. A previous broad attempt was stopped after eight minutes while CPU-bound in \`workflow-artifacts.test.js\`, without a final total. Its two earlier failures were separately reproduced read-only on baseline \`3db36635ac93c226af76ce7c281ef7f22735ccf8\`: \`node --test --test-name-pattern='preflight rejects an existing local reference with the wrong source scope' dist/test/spec-reference-migration.test.js\` (expected \`false\`, got \`true\`) and \`node --test --test-name-pattern='Spec serialized keys reject uppercase and hyphenated aliases' dist/test/validator.test.js\` (\`blocked-by\` was accepted).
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
    repeatedUpdate: await capturePairedRun(repeatedUpdateRun),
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
    results.parityPairs += samples.reduce(
      (total, sample) =>
        total + (sample.parity ? (sample.parityPairs ?? 1) : 0),
      0,
    );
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
      ...(name === "repeatedUpdate"
        ? {
            updateCount: samples[0]?.updateCount ?? 0,
            perUpdateBaselineP50Ms: median(
              samples.flatMap(({ baselineUpdateMs }) => baselineUpdateMs),
            ),
            perUpdateBaselineP95Ms: nearestRank(
              samples.flatMap(({ baselineUpdateMs }) => baselineUpdateMs),
              0.95,
            ),
            perUpdateWorkspaceP50Ms: median(
              samples.flatMap(({ workspaceUpdateMs }) => workspaceUpdateMs),
            ),
            perUpdateWorkspaceP95Ms: nearestRank(
              samples.flatMap(({ workspaceUpdateMs }) => workspaceUpdateMs),
              0.95,
            ),
            indexMapCompactionsMedian: median(
              samples.map(({ indexMapCompactions }) => indexMapCompactions),
            ),
            indexMapCompactionEntriesMedian: median(
              samples.map(
                ({ indexMapCompactionEntries }) => indexMapCompactionEntries,
              ),
            ),
          }
        : {}),
      samples,
    };
  }
  await mkdir(benchmarkDirectory, { recursive: true });
  await writeFile(
    join(benchmarkDirectory, `${outputBase}.json`),
    `${JSON.stringify(results, null, 2)}\n`,
  );
  const csvLines = [
    "workload,sample,baseline_ms,workspace_ms,raw_speedup,snapshot_materialization_ms,affected_paths,reparsed_artifacts,revalidated_reference_paths,update_count,baseline_update_p50_ms,baseline_update_p95_ms,workspace_update_p50_ms,workspace_update_p95_ms,index_map_compactions,index_map_compaction_entries,parity",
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
          values.updateCount ?? "",
          values.baselineUpdateMs ? median(values.baselineUpdateMs) : "",
          values.baselineUpdateMs
            ? nearestRank(values.baselineUpdateMs, 0.95)
            : "",
          values.workspaceUpdateMs ? median(values.workspaceUpdateMs) : "",
          values.workspaceUpdateMs
            ? nearestRank(values.workspaceUpdateMs, 0.95)
            : "",
          values.indexMapCompactions ?? "",
          values.indexMapCompactionEntries ?? "",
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
      repeatedUpdate: results.results.repeatedUpdate,
    }),
  );
  process.stdout.write(
    `${JSON.stringify(
      Object.fromEntries(
        Object.entries(results.results).map(([name, value]) => [
          name,
          {
            ...value.summary,
            ...(name === "repeatedUpdate"
              ? {
                  perUpdateWorkspaceP50Ms: value.perUpdateWorkspaceP50Ms,
                  perUpdateWorkspaceP95Ms: value.perUpdateWorkspaceP95Ms,
                  indexMapCompactionsMedian: value.indexMapCompactionsMedian,
                  indexMapCompactionEntriesMedian:
                    value.indexMapCompactionEntriesMedian,
                }
              : {}),
          },
        ]),
      ),
      null,
      2,
    )}\n`,
  );
}
