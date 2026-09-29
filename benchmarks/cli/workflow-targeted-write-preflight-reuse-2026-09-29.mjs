import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";

const repo = resolve(process.argv[2]);
const label = process.argv[3];
const baseline = "619985184fbc7863122e69ad9176c1cb2573a3ee";
const optimized = "5739510abdee3f39662046955c052a63dfd3746b";
const expectedRevision = label === "before" ? baseline : optimized;
if (!repo || !["before", "after"].includes(label)) {
  throw new Error(
    "Usage: node workflow-targeted-write-preflight-reuse-2026-09-29.mjs REPO_ROOT before|after",
  );
}
const revision = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: repo,
  encoding: "utf8",
}).trim();
if (revision !== expectedRevision)
  throw new Error(
    `expected ${label} at ${expectedRevision}, found ${revision}`,
  );
if (
  execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {
    cwd: repo,
    encoding: "utf8",
  }).trim()
)
  throw new Error("tracked worktree changes are not allowed during timing");

const sourceFixture = "/tmp/workflow-cli-bench.R2NpxP";
const cli = join(repo, "dist/workflow-cli.js");
const expectedFixtureSha256 =
  "35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33";
const routes = [
  {
    id: "repair-format-check-all",
    args: ["repair", "format", "--check", "--json"],
    expectedExit: 1,
    fixture: sourceFixture,
  },
  {
    id: "repair-format-check-targeted-spec",
    args: ["repair", "format", "specs/BenchSpec000A.spec", "--check", "--json"],
    expectedExit: 1,
    fixture: sourceFixture,
  },
  {
    id: "repair-format-write-all",
    args: ["repair", "format", "--write", "--json"],
    expectedExit: 0,
    write: true,
  },
  {
    id: "repair-format-write-targeted-spec",
    args: ["repair", "format", "specs/BenchSpec000A.spec", "--write", "--json"],
    expectedExit: 0,
    write: true,
  },
];
const digest = (value) => createHash("sha256").update(value).digest("hex");
function inventory(root) {
  const files = [];
  function walk(directory, prefix = "") {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if ([".git", "node_modules", "dist"].includes(entry.name)) continue;
      const filePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) walk(absolute, filePath);
      else if (entry.isFile())
        files.push({
          filePath: filePath.replaceAll("\\", "/"),
          bytes: readFileSync(absolute),
        });
    }
  }
  walk(root);
  files.sort((left, right) =>
    left.filePath < right.filePath
      ? -1
      : left.filePath > right.filePath
        ? 1
        : 0,
  );
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.filePath);
    hash.update("\0");
    hash.update(String(file.bytes.byteLength));
    hash.update("\0");
    hash.update(file.bytes);
    hash.update("\0");
  }
  return { files: files.length, sha256: hash.digest("hex") };
}
function buildInventory(root) {
  const files = [];
  function walk(directory, prefix = "") {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const filePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) walk(absolute, filePath);
      else if (entry.isFile())
        files.push({ filePath, bytes: readFileSync(absolute) });
    }
  }
  walk(root);
  files.sort((left, right) =>
    left.filePath < right.filePath
      ? -1
      : left.filePath > right.filePath
        ? 1
        : 0,
  );
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file.filePath);
    hash.update("\0");
    hash.update(String(file.bytes.byteLength));
    hash.update("\0");
    hash.update(file.bytes);
    hash.update("\0");
  }
  return { files: files.length, sha256: hash.digest("hex") };
}
function run(route) {
  const ownedTempDirectory = route.write
    ? mkdtempSync(join(tmpdir(), "workflow-targeted-write-preflight-"))
    : undefined;
  const fixtureRoot = route.write
    ? join(ownedTempDirectory, "repo")
    : route.fixture;
  try {
    if (route.write) cpSync(sourceFixture, fixtureRoot, { recursive: true });
    const start = performance.now();
    const child = spawnSync(
      process.execPath,
      [cli, ...route.args, "--root", fixtureRoot],
      {
        cwd: fixtureRoot,
        encoding: "utf8",
        maxBuffer: 128 * 1024 * 1024,
        env: process.env,
      },
    );
    const elapsedMs = Number((performance.now() - start).toFixed(3));
    if (child.error) throw child.error;
    const stdout = child.stdout ?? "";
    const stderr = child.stderr ?? "";
    return {
      elapsedMs,
      exitCode:
        child.status ?? (child.signal ? `signal:${child.signal}` : null),
      stdoutBytes: Buffer.byteLength(stdout),
      stderrBytes: Buffer.byteLength(stderr),
      stdoutSha256: digest(stdout),
      stderrSha256: digest(stderr),
      stdout,
      stderr,
    };
  } finally {
    if (ownedTempDirectory)
      rmSync(ownedTempDirectory, { recursive: true, force: true });
  }
}
function percentile(samples, quantile) {
  const ordered = [...samples].sort((left, right) => left - right);
  return ordered[Math.ceil(quantile * ordered.length) - 1];
}
function median(samples) {
  const ordered = [...samples].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 1) return ordered[middle];
  return (ordered[middle - 1] + ordered[middle]) / 2;
}
function stats(samples) {
  return {
    n: samples.length,
    minMs: Number(Math.min(...samples).toFixed(3)),
    medianMs: Number(median(samples).toFixed(4)),
    p95Ms: Number(percentile(samples, 0.95).toFixed(3)),
    maxMs: Number(Math.max(...samples).toFixed(3)),
  };
}
const fixtureBefore = inventory(sourceFixture);
if (
  fixtureBefore.files !== 69 ||
  fixtureBefore.sha256 !== expectedFixtureSha256
)
  throw new Error(
    `fixture identity mismatch: ${JSON.stringify(fixtureBefore)}`,
  );
const build = buildInventory(join(repo, "dist"));
const observations = new Map(routes.map((route) => [route.id, []]));
const exactOutputs = new Map(routes.map((route) => [route.id, []]));
const warmups = new Map(routes.map((route) => [route.id, []]));
for (let warmup = 0; warmup < 2; warmup += 1) {
  for (const route of routes) warmups.get(route.id).push(run(route));
}
for (let sample = 0; sample < 20; sample += 1) {
  for (const route of routes) {
    const result = run(route);
    if (result.exitCode !== route.expectedExit)
      throw new Error(`${route.id} exited ${result.exitCode}`);
    observations.get(route.id).push(result.elapsedMs);
    exactOutputs.get(route.id).push(result);
  }
}
const fixtureAfter = inventory(sourceFixture);
if (JSON.stringify(fixtureBefore) !== JSON.stringify(fixtureAfter))
  throw new Error("pristine fixture changed during benchmark");
const outputs = routes.map((route) => {
  const samples = observations.get(route.id);
  const observationsForRoute = exactOutputs.get(route.id);
  const variants = [
    ...new Set(
      observationsForRoute.map(({ exitCode, stdout, stderr }) =>
        JSON.stringify({ exitCode, stdout, stderr }),
      ),
    ),
  ];
  if (variants.length !== 1)
    throw new Error(`${route.id} exact output was unstable`);
  const exactOutput = JSON.parse(variants[0]);
  return {
    id: route.id,
    argvTemplate: [
      "node",
      "dist/workflow-cli.js",
      ...route.args,
      "--root",
      route.write ? "<fresh-mkdtemp-repository>" : route.fixture,
    ],
    expectedExitCode: route.expectedExit,
    statistics: stats(samples),
    samplesMs: samples,
    sampleOutputs: observationsForRoute.map(
      ({
        elapsedMs,
        exitCode,
        stdoutBytes,
        stderrBytes,
        stdoutSha256,
        stderrSha256,
      }) => ({
        elapsedMs,
        exitCode,
        stdoutBytes,
        stderrBytes,
        stdoutSha256,
        stderrSha256,
      }),
    ),
    exactOutput: {
      exitCode: exactOutput.exitCode,
      stdoutBytes: Buffer.byteLength(exactOutput.stdout),
      stderrBytes: Buffer.byteLength(exactOutput.stderr),
      stdoutSha256: digest(exactOutput.stdout),
      stderrSha256: digest(exactOutput.stderr),
      stdout: exactOutput.stdout,
      stderr: exactOutput.stderr,
    },
  };
});
const result = {
  schemaVersion: 1,
  label,
  capturedAt: new Date().toISOString(),
  revision,
  sourceDiffFromBaselineSha256: digest(
    execFileSync(
      "git",
      ["diff", "--binary", `${baseline}..${revision}`, "--", "src"],
      { cwd: repo, encoding: "buffer" },
    ),
  ),
  build,
  runtime: {
    node: process.version,
    platform: platform(),
    release: release(),
    arch: arch(),
    cpuModel: cpus()[0]?.model,
    logicalCpuCount: cpus().length,
  },
  parameters: {
    warmupsPerRoute: 2,
    measuredSamplesPerRoute: 20,
    routeOrder: "sequential round-robin; no concurrent CLI samples",
    timing:
      "fresh Node process, spawn through exit; fresh write-fixture copy excluded",
    median:
      "arithmetic mean of middle pair for even N; middle sample for odd N",
    p95: "nearest rank: sorted sample at ceil(0.95 * N)",
    writeFixture:
      "a unique mkdtemp-owned parent and cloned repo per write invocation; removed after the invocation",
  },
  buildProvenanceNote:
    "The runner records a SHA-256 inventory of the dist tree present during the campaign. The baseline CLI build artifact was not archived or independently verified against the baseline source, so the recorded hash is not independent source-to-binary provenance.",
  fixture: { ...fixtureBefore, unchangedDuringRun: true },
  routes: outputs,
};
if (label === "after") {
  const beforePath = join(
    repo,
    "benchmarks/cli/workflow-targeted-write-preflight-reuse-2026-09-29-before.json",
  );
  const before = JSON.parse(readFileSync(beforePath, "utf8"));
  for (const route of result.routes) {
    const previous = before.routes.find(({ id }) => id === route.id);
    if (
      !previous ||
      JSON.stringify(previous.exactOutput) !== JSON.stringify(route.exactOutput)
    )
      throw new Error(`${route.id} exact before/after output mismatch`);
  }
}
writeFileSync(
  join(
    repo,
    `benchmarks/cli/workflow-targeted-write-preflight-reuse-2026-09-29-${label}.json`,
  ),
  `${JSON.stringify(result, null, 2)}\n`,
);
process.stdout.write(
  `${JSON.stringify(
    {
      revision,
      build,
      fixture: result.fixture,
      routes: result.routes.map(({ id, statistics, exactOutput }) => ({
        id,
        statistics,
        exitCode: exactOutput.exitCode,
        stdoutSha256: exactOutput.stdoutSha256,
        stderrSha256: exactOutput.stderrSha256,
      })),
    },
    null,
    2,
  )}\n`,
);
