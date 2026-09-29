#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import inspector from "node:inspector";
import { cpus, platform, release, arch } from "node:os";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "../..");
const fixtureRoot = "/tmp/workflow-cli-bench.R2NpxP";
const cliPath = join(repositoryRoot, "dist/workflow-cli.js");
const runSuffix = process.argv[3] ?? "";
if (runSuffix !== "" && !/^[a-z0-9-]+$/.test(runSuffix)) {
  throw new Error("Run suffix must contain lowercase letters, digits, or hyphens.");
}
const runLabel = `workflow-formatter-hotpath-2026-09-29${runSuffix ? `-${runSuffix}` : ""}`;
const artifactStem = join(
  repositoryRoot,
  `benchmarks/cli/${runLabel}`,
);
const expectedFixtureSha256 =
  "35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33";
const routes = [
  {
    id: "repair-format-check-all",
    args: ["repair", "format", "--check", "--json", "--root", fixtureRoot],
    expectedExitCode: 1,
  },
  {
    id: "repair-format-check-targeted-spec",
    args: [
      "repair",
      "format",
      "specs/BenchSpec000A.spec",
      "--check",
      "--json",
      "--root",
      fixtureRoot,
    ],
    expectedExitCode: 1,
  },
  {
    id: "repository-check",
    args: ["check", "--json", "--root", fixtureRoot],
    expectedExitCode: 0,
  },
  {
    id: "query-list-task",
    args: ["query", "list", "task", "--json", "--root", fixtureRoot],
    expectedExitCode: 0,
  },
];

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function inventoryFixture(root) {
  const files = [];
  async function walk(directory, relativeDirectory = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      if ([".git", "node_modules", "dist"].includes(entry.name)) continue;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute, path);
      } else if (entry.isFile()) {
        const bytes = await readFile(absolute);
        files.push({ path: path.replaceAll("\\", "/"), bytes });
      }
    }
  }
  await walk(root);
  files.sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.path);
    hash.update("\0");
    hash.update(String(file.bytes.byteLength));
    hash.update("\0");
    hash.update(file.bytes);
    hash.update("\0");
  }
  return { files: files.length, sha256: hash.digest("hex") };
}

function gitRevision() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(result.stderr || "git rev-parse failed");
  return result.stdout.trim();
}

function gitState() {
  const staged = spawnSync("git", ["diff", "--cached", "--binary"], {
    cwd: repositoryRoot,
    encoding: "buffer",
  });
  const unstaged = spawnSync("git", ["diff", "--binary"], {
    cwd: repositoryRoot,
    encoding: "buffer",
  });
  if (staged.status !== 0 || unstaged.status !== 0) {
    throw new Error("Could not capture the tracked source diff identity.");
  }
  return {
    runSuffix: runSuffix || "base",
    stagedDiffSha256: digest(staged.stdout ?? Buffer.alloc(0)),
    unstagedDiffSha256: digest(unstaged.stdout ?? Buffer.alloc(0)),
  };
}

function percentile(samples, quantile) {
  const ordered = [...samples].sort((left, right) => left - right);
  return ordered[Math.ceil(quantile * ordered.length) - 1];
}

function statistics(samples) {
  return {
    count: samples.length,
    minMs: Number(Math.min(...samples).toFixed(3)),
    medianMs: Number(percentile(samples, 0.5).toFixed(3)),
    p95Ms: Number(percentile(samples, 0.95).toFixed(3)),
    maxMs: Number(Math.max(...samples).toFixed(3)),
  };
}

function runProcess(route) {
  const start = performance.now();
  const child = spawnSync(process.execPath, [cliPath, ...route.args], {
    cwd: fixtureRoot,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    env: process.env,
  });
  const elapsedMs = performance.now() - start;
  if (child.error) throw child.error;
  return {
    elapsedMs: Number(elapsedMs.toFixed(3)),
    exitCode: child.status ?? (child.signal ? `signal:${child.signal}` : null),
    stdoutBytes: Buffer.byteLength(child.stdout ?? ""),
    stderrBytes: Buffer.byteLength(child.stderr ?? ""),
    stdoutSha256: digest(child.stdout ?? ""),
    stderrSha256: digest(child.stderr ?? ""),
  };
}

function inspectorPost(session, method, params = {}) {
  return new Promise((resolveResult, reject) => {
    session.post(method, params, (error, result) => {
      if (error) reject(error);
      else resolveResult(result);
    });
  });
}

function profileFrame(frame) {
  let generatedPath = frame.url || `script:${frame.scriptId}`;
  let sourcePath;
  if (frame.url?.startsWith("file:")) {
    try {
      const absolute = fileURLToPath(frame.url);
      generatedPath = relative(repositoryRoot, absolute).replaceAll("\\", "/");
      const distRoot = `${join(repositoryRoot, "dist")}${sep}`;
      if (absolute.startsWith(distRoot)) {
        sourcePath = generatedPath
          .replace(/^dist\//, "src/")
          .replace(/\.js$/, ".ts");
      }
    } catch {
      // Keep the URL label if it cannot be converted to a filesystem path.
    }
  }
  return {
    ...(sourcePath === undefined ? {} : { sourcePath }),
    generatedPath,
    function: frame.functionName || "(anonymous)",
    generatedLine:
      frame.lineNumber === undefined ? undefined : frame.lineNumber + 1,
    generatedColumn:
      frame.columnNumber === undefined ? undefined : frame.columnNumber + 1,
  };
}

function summarizeProfile(profile, route, exitCode, profilePath, wallMs) {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map();
  for (const node of profile.nodes) {
    for (const childId of node.children ?? []) parents.set(childId, node.id);
  }
  const selfMicros = new Map();
  const inclusiveMicros = new Map();
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  for (let index = 0; index < samples.length; index += 1) {
    const leafId = samples[index];
    const delta = deltas[index] ?? 0;
    selfMicros.set(leafId, (selfMicros.get(leafId) ?? 0) + delta);
    for (let nodeId = leafId; nodeId !== undefined; nodeId = parents.get(nodeId)) {
      inclusiveMicros.set(
        nodeId,
        (inclusiveMicros.get(nodeId) ?? 0) + delta,
      );
    }
  }
  function ranked(weights, appOnly = false) {
    const totals = new Map();
    for (const [id, micros] of weights) {
      const node = nodes.get(id);
      if (!node) continue;
      const frame = profileFrame(node.callFrame);
      if (appOnly && !frame.sourcePath) continue;
      const key = JSON.stringify(frame);
      const current = totals.get(key) ?? { ...frame, micros: 0, samples: 0 };
      current.micros += micros;
      current.samples += node.hitCount ?? 0;
      totals.set(key, current);
    }
    return [...totals.values()]
      .sort((left, right) => right.micros - left.micros)
      .slice(0, 20)
      .map(({ micros, samples, ...frame }) => ({
        ...frame,
        sampledMs: Number((micros / 1000).toFixed(3)),
        samples,
      }));
  }
  return {
    route: route.id,
    argv: ["node", "dist/workflow-cli.js", ...route.args],
    exitCode,
    profiledWallMs: Number(wallMs.toFixed(3)),
    profilePath: relative(repositoryRoot, profilePath),
    sampleCount: samples.length,
    sampleDeltaTotalMs: Number(
      (deltas.reduce((sum, delta) => sum + delta, 0) / 1000).toFixed(3),
    ),
    topSelfTime: ranked(selfMicros),
    topInclusiveTime: ranked(inclusiveMicros),
    topAppSelfTime: ranked(selfMicros, true),
    topAppInclusiveTime: ranked(inclusiveMicros, true),
  };
}

async function runTimings() {
  const warmups = 2;
  const repetitions = 20;
  const fixtureBefore = await inventoryFixture(fixtureRoot);
  if (fixtureBefore.sha256 !== expectedFixtureSha256) {
    throw new Error(`Fixture digest mismatch before timing: ${fixtureBefore.sha256}`);
  }
  const observations = new Map(routes.map(({ id }) => [id, []]));
  const metadata = new Map(routes.map(({ id }) => [id, []]));

  for (let index = 0; index < warmups; index += 1) {
    for (const route of routes) runProcess(route);
  }
  for (let index = 0; index < repetitions; index += 1) {
    for (const route of routes) {
      const result = runProcess(route);
      observations.get(route.id).push(result.elapsedMs);
      metadata.get(route.id).push({
        exitCode: result.exitCode,
        stdoutBytes: result.stdoutBytes,
        stderrBytes: result.stderrBytes,
        stdoutSha256: result.stdoutSha256,
        stderrSha256: result.stderrSha256,
      });
    }
  }

  const fixtureAfter = await inventoryFixture(fixtureRoot);
  if (fixtureAfter.sha256 !== fixtureBefore.sha256) {
    throw new Error(`Fixture changed during timing: ${fixtureAfter.sha256}`);
  }
  const fixture = {
    ...fixtureBefore,
    root: fixtureRoot,
    identityAlgorithm: "sha256",
    expectedSha256: expectedFixtureSha256,
    matchesExpected: fixtureBefore.sha256 === expectedFixtureSha256,
    unchangedDuringRun: fixtureBefore.sha256 === fixtureAfter.sha256,
  };
  const routeResults = routes.map((route) => {
    const samples = observations.get(route.id);
    const outputs = metadata.get(route.id);
    const variants = new Set(
      outputs.map((sample) =>
        JSON.stringify([
          sample.exitCode,
          sample.stdoutBytes,
          sample.stderrBytes,
          sample.stdoutSha256,
          sample.stderrSha256,
        ]),
      ),
    );
    const exitCodes = [...new Set(outputs.map((sample) => sample.exitCode))];
    return {
      id: route.id,
      expectedExitCode: route.expectedExitCode,
      argv: ["node", "dist/workflow-cli.js", ...route.args],
      statistics: statistics(samples),
      samplesMs: samples,
      exitCodes,
      stableOutputVariants: variants.size,
      outputParity: outputs,
    };
  });
  if (routeResults.some((route) =>
    route.exitCodes.length !== 1 || route.exitCodes[0] !== route.expectedExitCode || route.stableOutputVariants !== 1,
  )) {
    throw new Error("One or more routes changed exit status or output across samples.");
  }
  const result = {
    schemaVersion: 1,
    label: runLabel,
    capturedAt: new Date().toISOString(),
    revision: gitRevision(),
    codeState: gitState(),
    runtime: {
      node: process.version,
      platform: platform(),
      release: release(),
      arch: arch(),
      cpuModel: cpus()[0]?.model,
      logicalCpuCount: cpus().length,
    },
    fixture,
    parameters: {
      warmupsPerRoute: warmups,
      measuredSamplesPerRoute: repetitions,
      order: "sequential round-robin by route; no concurrent samples",
      timing: "fresh Node process, wall clock from spawn through exit",
      cliPath,
    },
    routes: routeResults,
  };
  if (!result.fixture.matchesExpected) {
    throw new Error(`Fixture digest changed: ${fixture.sha256}`);
  }
  await writeFile(`${artifactStem}-measurements.json`, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify({
      fixture: result.fixture,
      routes: result.routes.map(({ id, statistics: stats }) => ({ id, ...stats })),
    }, null, 2)}\n`,
  );
}

async function runProfiles() {
  const fixtureBefore = await inventoryFixture(fixtureRoot);
  if (fixtureBefore.sha256 !== expectedFixtureSha256) {
    throw new Error(`Fixture digest mismatch before profiling: ${fixtureBefore.sha256}`);
  }
  const cliUrl = pathToFileURL(cliPath).href;
  const cliModule = await import(cliUrl);
  if (typeof cliModule.runWorkflowCli !== "function") {
    throw new Error(`Missing runWorkflowCli export in ${cliPath}`);
  }

  const session = new inspector.Session();
  session.connect();
  await inspectorPost(session, "Profiler.enable");
  await inspectorPost(session, "Profiler.setSamplingInterval", { interval: 250 });
  const summaries = [];
  try {
    // The query route returns the complete task inventory; profile it through
    // the real child-process path below to avoid wrapping its output stream.
    for (const route of routes.filter(({ id }) => id !== "query-list-task")) {
      await inspectorPost(session, "Profiler.start");
      const started = performance.now();
      const exitCode = await cliModule.runWorkflowCli(route.args);
      const wallMs = performance.now() - started;
      const stopped = await inspectorPost(session, "Profiler.stop");
      const profilePath = `${artifactStem}-${route.id}.cpuprofile`;
      await writeFile(profilePath, `${JSON.stringify(stopped.profile)}\n`);
      summaries.push(
        summarizeProfile(
          stopped.profile,
          route,
          exitCode,
          profilePath,
          wallMs,
        ),
      );
    }
  } finally {
    session.disconnect();
  }
  const fullProcessProfiles = [];
  const profileDirectory = join(repositoryRoot, "benchmarks/cli");
  for (const route of routes) {
    const profileName = `${runLabel}-${route.id}-full-process.cpuprofile`;
    const profilePath = join(profileDirectory, profileName);
    const started = performance.now();
    const child = spawnSync(
      process.execPath,
      [
        "--cpu-prof",
        `--cpu-prof-dir=${profileDirectory}`,
        `--cpu-prof-name=${profileName}`,
        "--cpu-prof-interval=250",
        cliPath,
        ...route.args,
      ],
      {
        cwd: fixtureRoot,
        encoding: "utf8",
        maxBuffer: 128 * 1024 * 1024,
        env: process.env,
      },
    );
    const fullProcessWallMs = performance.now() - started;
    if (child.error) throw child.error;
    const profile = JSON.parse(await readFile(profilePath, "utf8"));
    fullProcessProfiles.push({
      ...summarizeProfile(
        profile,
        route,
        child.status ?? (child.signal ? `signal:${child.signal}` : null),
        profilePath,
        fullProcessWallMs,
      ),
      profileScope:
        "fresh Node process; includes Node startup, CLI module imports, and command execution",
      stdoutBytes: Buffer.byteLength(child.stdout ?? ""),
      stderrBytes: Buffer.byteLength(child.stderr ?? ""),
      stdoutSha256: digest(child.stdout ?? ""),
      stderrSha256: digest(child.stderr ?? ""),
    });
  }
  const fixtureAfter = await inventoryFixture(fixtureRoot);
  if (fixtureAfter.sha256 !== fixtureBefore.sha256) {
    throw new Error(`Fixture changed during profiling: ${fixtureAfter.sha256}`);
  }
  const result = {
    schemaVersion: 1,
    label: runLabel,
    capturedAt: new Date().toISOString(),
    revision: gitRevision(),
    codeState: gitState(),
    fixture: fixtureBefore,
    entry: {
      path: relative(repositoryRoot, cliPath),
      importedBeforeProfilerStart: true,
      profiler: "V8 CPU Profiler through node:inspector",
      samplingIntervalMicros: 250,
      scope: "runWorkflowCli call only; process startup and module import excluded",
    },
    profiles: summaries,
    fullProcessProfileScope:
      "Node --cpu-prof in a fresh process; includes Node startup, CLI imports, and command execution",
    fullProcessSamplingIntervalMicros: 250,
    fullProcessProfiles,
  };
  await writeFile(`${artifactStem}-profiles.json`, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify({
      fixture: result.fixture,
      profiles: summaries.map(({ route, exitCode, profiledWallMs, sampleCount, sampleDeltaTotalMs, topAppSelfTime }) => ({
        route,
        exitCode,
        profiledWallMs,
        sampleCount,
        sampleDeltaTotalMs,
        topAppSelfTime: topAppSelfTime.slice(0, 8),
      })),
      fullProcessProfiles: fullProcessProfiles.map(({ route, exitCode, profiledWallMs, sampleCount, sampleDeltaTotalMs, topAppSelfTime }) => ({
        route,
        exitCode,
        profiledWallMs,
        sampleCount,
        sampleDeltaTotalMs,
        topAppSelfTime: topAppSelfTime.slice(0, 8),
      })),
    }, null, 2)}\n`,
  );
}

const mode = process.argv[2];
if (mode === "timings") await runTimings();
else if (mode === "profiles") await runProfiles();
else {
  process.stderr.write(
    "Usage: node benchmarks/cli/workflow-formatter-hotpath-2026-09-29-profile.mjs <timings|profiles>\n",
  );
  process.exitCode = 2;
}
