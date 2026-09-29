import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { checkRepositoryWithDiscovery } from "../../dist/checked-repository.js";
import { getTaskReadinessDetail } from "../../dist/repository-graph.js";
import { resolveWorkflowDefinitionFromAnalysis } from "../../dist/vscode/definition.js";
import { WorkflowDocumentAnalysisService } from "../../dist/vscode/document-analysis.js";
import { SpecdClient } from "../../dist/specd-client.js";
import { WorkflowWorkspace } from "../../dist/workflow-workspace.js";

const runnerPath = fileURLToPath(import.meta.url);
const benchmarkDirectory = dirname(runnerPath);
const repositoryRoot = resolve(benchmarkDirectory, "../..");
const outputBase = "workflow-specd-rpc-transport-2026-09-30";
const fixtureName = "workflow-cli-bun-packaging-fixture-2026-09-29.tar.gz";
const fixtureArchive = join(benchmarkDirectory, "fixtures", fixtureName);
const sampleCount = 10;
const warmupCount = 2;
const candidateCodeFiles = [
  "src/specd-client.ts",
  "src/specd-endpoint.ts",
  "src/specd-main.ts",
  "src/specd-protocol.ts",
  "src/specd-server.ts",
  "src/workflow-workspace.ts",
  "src/vscode/definition.ts",
  "src/vscode/document-analysis.ts",
  "src/test/specd-protocol.test.ts",
  "src/test/specd-rpc-transport.test.ts",
  "benchmarks/cli/workflow-specd-rpc-transport-2026-09-30.mjs",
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
  const values = Object.fromEntries(
    parts.map(({ type, value }) => [type, value]),
  );
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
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

function summarize(values) {
  return {
    samples: values.length,
    medianMs: median(values),
    p95Ms: nearestRank(values, 0.95),
  };
}

async function createFixtureRoot() {
  const root = await mkdtemp(join(tmpdir(), "specd-rpc-benchmark-"));
  execFileSync("tar", ["-xzf", fixtureArchive, "-C", root], {
    stdio: "ignore",
  });
  return root;
}

async function sourceFingerprint() {
  const hash = createHash("sha256");
  for (const path of candidateCodeFiles) {
    hash.update(path).update("\0");
    hash.update(await readFile(join(repositoryRoot, path))).update("\0");
  }
  return hash.digest("hex");
}

async function launchDaemon(root) {
  const entrypoint = join(repositoryRoot, "dist/specd-main.js");
  const started = performance.now();
  const child = spawn(process.execPath, [entrypoint, "--no-watch", root], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk.toString("utf8")));
  try {
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("specd readiness timed out.")),
        15_000,
      );
      lines.once("line", (line) => {
        clearTimeout(timer);
        try {
          const record = JSON.parse(line);
          assert.equal(record.ready, true);
          resolve(record);
        } catch (error) {
          reject(error);
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`specd exited before ready (${code}): ${stderr}`));
      });
    });
    return {
      child,
      lines,
      ready,
      startAndIndexMs: performance.now() - started,
    };
  } catch (error) {
    child.kill("SIGTERM");
    throw error;
  }
}

async function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("specd did not exit within 5 seconds."));
    }, 5_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function definitionInput(root) {
  const path = "specs/BenchSpec000A.spec";
  const source = execFileSync("tar", ["-xOzf", fixtureArchive, `./${path}`], {
    encoding: "utf8",
  });
  const target = "@plan.BenchPlan000.O1";
  const line = source.split("\n").findIndex((value) => value.includes(target));
  assert.ok(line >= 0, "fixture has a definition reference");
  const character = source.split("\n")[line].indexOf(target) + 2;
  const service = new WorkflowDocumentAnalysisService();
  return {
    path,
    position: { line, character },
    expected: async (workspace) => {
      const checked = workspace.getCheckedRepositorySnapshot();
      const analysis = service.analyze({
        uri: pathToFileURL(join(root, path)).toString(),
        path,
        version: workspace.snapshot.version,
        source,
      });
      return resolveWorkflowDefinitionFromAnalysis(
        root,
        analysis,
        { line, character },
        checked,
        service,
        () => workspace.snapshot.version,
      );
    },
  };
}

function expectedTaskStatus(workspace) {
  const target = "@task.BenchEpic000.T0001";
  const readiness = getTaskReadinessDetail(
    workspace.getCheckedRepositorySnapshot(),
    "BenchEpic000",
    "T0001",
  );
  assert.ok(readiness, "fixture task status resolves");
  return {
    kind: "task",
    target,
    status: readiness.task.status,
    ready: readiness.ready,
    reasons: readiness.reasons,
    unresolvedBlockers: readiness.unresolvedBlockers,
    epicId: readiness.epicId,
    phaseId: readiness.phaseId,
    filePath: readiness.filePath,
  };
}

async function timed(action) {
  const started = performance.now();
  const value = await action();
  return { value, elapsedMs: performance.now() - started };
}

async function measureSample(iteration) {
  const root = await createFixtureRoot();
  let child;
  let client;
  let referenceWorkspace;
  const sample = { iteration, measured: iteration >= warmupCount };
  try {
    const initial = await launchDaemon(root);
    child = initial.child;
    sample.daemonStartAndIndexMs = initial.startAndIndexMs;
    client = await SpecdClient.connect(root);
    referenceWorkspace = await WorkflowWorkspace.open(root);
    sample.postIndexMemory = (await client.health()).memory;
    const definition = definitionInput(root);
    const statusExpected = expectedTaskStatus(referenceWorkspace);
    const expectedDefinition = await definition.expected(referenceWorkspace);
    const expectedCheck = (await checkRepositoryWithDiscovery(root)).result;
    const methods = {
      check: () => client.check(),
      references: () => client.references(),
      graph: () => client.graph(),
      definition: () => client.definition(definition),
      status: () => client.status({ target: statusExpected.target }),
      health: () => client.health(),
    };
    sample.parity = {
      check:
        assert.deepEqual(await methods.check(), expectedCheck) === undefined,
      references:
        assert.deepEqual(
          await methods.references(),
          referenceWorkspace.snapshot.references,
        ) === undefined,
      graph:
        assert.deepEqual(
          await methods.graph(),
          referenceWorkspace.snapshot.graph,
        ) === undefined,
      definition:
        assert.deepEqual(await methods.definition(), expectedDefinition) ===
        undefined,
      status:
        assert.deepEqual(await methods.status(), statusExpected) === undefined,
    };
    for (let warmup = 0; warmup < 2; warmup += 1)
      for (const method of Object.keys(methods)) await methods[method]();
    const rpc = {};
    for (const method of Object.keys(methods)) {
      rpc[method] = [];
      for (let index = 0; index < 10; index += 1) {
        const result = await timed(methods[method]);
        rpc[method].push(result.elapsedMs);
      }
    }
    sample.warmRpcMs = rpc;
    const oneFilePath = "specs/BenchSpec000A.spec";
    const oneFileAbsolute = join(root, oneFilePath);
    const originalOneFile = await readFile(oneFileAbsolute, "utf8");
    const changedOneFile = originalOneFile.replace(
      "generated CLI benchmark fixture",
      `generated CLI benchmark fixture update ${iteration + 1}`,
    );
    await writeFile(oneFileAbsolute, changedOneFile);
    const oneFileBaseline = await timed(async () =>
      checkRepositoryWithDiscovery(root),
    );
    const oneFileRpc = await timed(async () => {
      await client.notifyFilesChanged([oneFilePath]);
      return client.health();
    });
    const oneFileCheck = await client.check();
    assert.deepEqual(oneFileCheck, oneFileBaseline.value.result);
    sample.oneFileUpdate = {
      notificationAndBarrierMs: oneFileRpc.elapsedMs,
      fullCheckMs: oneFileBaseline.elapsedMs,
      changedPaths: 1,
      parity: true,
    };

    const hundredPaths = Array.from(
      { length: 100 },
      (_, index) => `specs/Generated${String(index + 1).padStart(3, "0")}.spec`,
    );
    await Promise.all(
      hundredPaths.map(async (path, index) => {
        const id = String(index + 1).padStart(3, "0");
        await writeFile(
          join(root, path),
          `spec Generated${id}\nstatus proposed\nbasis inferred\nlocation benchmark\nderives_from [@plan.BenchPlan000.O1]\n`,
        );
      }),
    );
    const hundredBaseline = await timed(async () =>
      checkRepositoryWithDiscovery(root),
    );
    const hundredRpc = await timed(async () => {
      await client.notifyFilesCreated(hundredPaths);
      return client.health();
    });
    assert.deepEqual(await client.check(), hundredBaseline.value.result);
    sample.hundredFileUpdate = {
      notificationAndBarrierMs: hundredRpc.elapsedMs,
      fullCheckMs: hundredBaseline.elapsedMs,
      changedPaths: hundredPaths.length,
      parity: true,
    };

    const oldPid = (await client.health()).pid;
    const restartStarted = performance.now();
    child.kill("SIGTERM");
    await waitForExit(child);
    const restarted = await launchDaemon(root);
    child = restarted.child;
    await client.reconnect();
    const restartedHealth = await client.health();
    assert.notEqual(restartedHealth.pid, oldPid);
    assert.equal(restartedHealth.workspaceVersion, 1);
    assert.deepEqual(
      await client.check(),
      (await checkRepositoryWithDiscovery(root)).result,
    );
    sample.processRestartReconnectHealthCheckParityMs =
      performance.now() - restartStarted;
    sample.restartUsedDistinctPid = true;
    sample.parity.afterRestart = true;
    await client.shutdown();
    client = undefined;
    await waitForExit(child);
    child = undefined;
    return sample;
  } finally {
    await client?.close();
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await waitForExit(child).catch(() => child.kill("SIGKILL"));
    }
    referenceWorkspace?.close();
    await rm(root, { recursive: true, force: true });
  }
}

function summarizeSamples(samples, select) {
  const values = samples.filter(({ measured }) => measured).map(select);
  return summarize(values);
}

function report(results) {
  const rows = Object.entries(results.summary.warmRpc)
    .map(
      ([method, value]) =>
        `- **Warm ${method} RPC:** ${value.medianMs.toFixed(3)} ms median, ${value.p95Ms.toFixed(3)} ms p95.`,
    )
    .join("\n");
  const one = results.summary.oneFileUpdate;
  const many = results.summary.hundredFileUpdate;
  return `# Persistent specd RPC transport benchmark

- Run started (IST): ${results.runStartedAtIst}
- Source commit: ${results.source.commit}
- Source SHA-256: ${results.source.sha256}
- Fixture: 69-file CLI benchmark archive, SHA-256 ${results.fixture.archiveSha256}
- Runtime: Node ${results.runtime.node}, ${results.runtime.platform} ${results.runtime.arch}; ${results.runtime.cpu}
- Sampling: ${warmupCount} warmup + ${sampleCount} measured process runs; each measured run has 10 warm RPC samples per method; medians and nearest-rank p95.
- Parity: every measured run matched complete check, references, graph, definition, status, one-file update, 100-file update, and post-restart check results. Process restart used a new daemon PID.

## Results

- Daemon process start plus initial index: ${results.summary.daemonStartAndIndex.medianMs.toFixed(3)} ms median, ${results.summary.daemonStartAndIndex.p95Ms.toFixed(3)} ms p95.
${rows}
- One-file update notification plus health barrier: ${one.notificationAndBarrier.medianMs.toFixed(3)} ms median; paired current full check ${one.fullCheck.medianMs.toFixed(3)} ms.
- 100-file update notification plus health barrier: ${many.notificationAndBarrier.medianMs.toFixed(3)} ms median; paired current full check ${many.fullCheck.medianMs.toFixed(3)} ms.
- Process restart/reconnect plus post-restart health/check/parity validation sequence: ${results.summary.processRestartReconnectHealthCheckParity.medianMs.toFixed(3)} ms median, ${results.summary.processRestartReconnectHealthCheckParity.p95Ms.toFixed(3)} ms p95.
- Post-index daemon memory from the health RPC: RSS ${results.summary.postIndexMemory.rssMedianMiB.toFixed(2)} MiB; heap ${results.summary.postIndexMemory.heapMedianMiB.toFixed(2)} MiB.

## Measurement limits

- Update timing covers the notification write through a same-connection health response, which serializes behind the file update. Full check timings are a separate current-checker context measurement; they are not a like-for-like speedup denominator. No aggregate speedup is claimed.
- The daemon benchmark uses --no-watch so each measured file update is delivered once through the explicit JSON-RPC notification API. Normal standalone daemon startup watches files.
- The fixture and run are local macOS measurements; Windows named-pipe runtime and ACL behavior were not executed here.
- This is a new daemon transport measurement, not a matched pre-optimization 28c6ebe comparison. Existing history and prior measurements remain unchanged.

## Reproduction

Run nub run build then node benchmarks/cli/${outputBase}.mjs from the repository root. The runner writes the JSON, CSV, and Markdown report beside itself. Its source SHA-256 covers the implementation, focused tests, reused definition helpers, and benchmark runner listed in the JSON.
`;
}

const runStartedAtIst = localIstTimestamp();
const fixtureBytes = await readFile(fixtureArchive);
const archiveSha256 = createHash("sha256").update(fixtureBytes).digest("hex");
const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: repositoryRoot,
  encoding: "utf8",
}).trim();
const samples = [];
for (let iteration = 0; iteration < warmupCount + sampleCount; iteration += 1)
  samples.push(await measureSample(iteration));

const measured = samples.filter(({ measured }) => measured);
const warmRpc = {};
for (const method of Object.keys(measured[0].warmRpcMs)) {
  const values = measured.flatMap(({ warmRpcMs }) => warmRpcMs[method]);
  warmRpc[method] = summarize(values);
}
const memory = measured.map(({ postIndexMemory }) => postIndexMemory);
const results = {
  schemaVersion: 1,
  benchmark: "persistent-specd-rpc-transport",
  runStartedAtIst,
  source: {
    commit: sourceCommit,
    sha256: await sourceFingerprint(),
    files: candidateCodeFiles,
  },
  fixture: { archive: fixtureName, archiveSha256, fileCount: 69 },
  runtime: {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0]?.model ?? "unknown",
  },
  sampling: {
    warmupRuns: warmupCount,
    measuredRuns: sampleCount,
    rpcSamplesPerMethodPerRun: 10,
    percentiles: "median and nearest-rank p95",
  },
  summary: {
    daemonStartAndIndex: summarizeSamples(
      samples,
      ({ daemonStartAndIndexMs }) => daemonStartAndIndexMs,
    ),
    warmRpc,
    oneFileUpdate: {
      notificationAndBarrier: summarize(
        measured.map(
          ({ oneFileUpdate }) => oneFileUpdate.notificationAndBarrierMs,
        ),
      ),
      fullCheck: summarize(
        measured.map(({ oneFileUpdate }) => oneFileUpdate.fullCheckMs),
      ),
    },
    hundredFileUpdate: {
      notificationAndBarrier: summarize(
        measured.map(
          ({ hundredFileUpdate }) => hundredFileUpdate.notificationAndBarrierMs,
        ),
      ),
      fullCheck: summarize(
        measured.map(({ hundredFileUpdate }) => hundredFileUpdate.fullCheckMs),
      ),
    },
    processRestartReconnectHealthCheckParity: summarizeSamples(
      samples,
      ({ processRestartReconnectHealthCheckParityMs }) =>
        processRestartReconnectHealthCheckParityMs,
    ),
    postIndexMemory: {
      rssMedianMiB:
        median(memory.map(({ rssBytes }) => rssBytes)) / (1024 * 1024),
      heapMedianMiB:
        median(memory.map(({ heapUsedBytes }) => heapUsedBytes)) /
        (1024 * 1024),
      samples: memory,
    },
  },
  samples,
};

const csvRows = [
  "iteration,measured,measurement,sample_index,value_ms,baseline_full_check_ms,rss_bytes,heap_bytes,parity",
];
for (const sample of samples) {
  const add = (measurement, index, value, baseline = "", parity = true) =>
    csvRows.push(
      [
        sample.iteration,
        sample.measured,
        measurement,
        index,
        Number(value).toFixed(6),
        baseline === "" ? "" : Number(baseline).toFixed(6),
        sample.postIndexMemory.rssBytes,
        sample.postIndexMemory.heapUsedBytes,
        parity,
      ].join(","),
    );
  add("daemon_start_and_index", 0, sample.daemonStartAndIndexMs);
  for (const [method, values] of Object.entries(sample.warmRpcMs))
    values.forEach((value, index) => add(`warm_rpc_${method}`, index, value));
  add(
    "one_file_notification_and_barrier",
    0,
    sample.oneFileUpdate.notificationAndBarrierMs,
    sample.oneFileUpdate.fullCheckMs,
    sample.oneFileUpdate.parity,
  );
  add(
    "hundred_file_notification_and_barrier",
    0,
    sample.hundredFileUpdate.notificationAndBarrierMs,
    sample.hundredFileUpdate.fullCheckMs,
    sample.hundredFileUpdate.parity,
  );
  add(
    "process_restart_reconnect_health_check_parity",
    0,
    sample.processRestartReconnectHealthCheckParityMs,
    "",
    sample.restartUsedDistinctPid,
  );
}

await writeFile(
  join(benchmarkDirectory, `${outputBase}.json`),
  `${JSON.stringify(results, null, 2)}\n`,
);
await writeFile(
  join(benchmarkDirectory, `${outputBase}.csv`),
  `${csvRows.join("\n")}\n`,
);
await writeFile(join(benchmarkDirectory, `${outputBase}.md`), report(results));
process.stdout.write(
  `${JSON.stringify({ runStartedAtIst, summary: results.summary }, null, 2)}\n`,
);
