import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, platform, release } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";

const repo = resolve(process.argv[2]);
const label = process.argv[3];
if (!repo || !label || !/^[a-z0-9-]+$/.test(label)) {
  throw new Error(
    "Usage: node workflow-formatter-targeted-projection-2026-09-29.mjs REPO_ROOT LABEL",
  );
}
const sourceFixture = "/tmp/workflow-cli-bench.R2NpxP";
const workingWriteFixture = `/tmp/workflow-cli-bench-target-write-${label}`;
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
    fixture: workingWriteFixture,
    write: true,
  },
  {
    id: "repair-format-write-targeted-spec",
    args: ["repair", "format", "specs/BenchSpec000A.spec", "--write", "--json"],
    expectedExit: 0,
    fixture: workingWriteFixture,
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
function prepareWriteFixture() {
  rmSync(workingWriteFixture, { recursive: true, force: true });
  cpSync(sourceFixture, workingWriteFixture, { recursive: true });
}
function run(route) {
  if (route.write) prepareWriteFixture();
  const start = performance.now();
  const child = spawnSync(
    process.execPath,
    [cli, ...route.args, "--root", route.fixture],
    {
      cwd: route.fixture,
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
    exitCode: child.status ?? (child.signal ? `signal:${child.signal}` : null),
    stdoutBytes: Buffer.byteLength(stdout),
    stderrBytes: Buffer.byteLength(stderr),
    stdoutSha256: digest(stdout),
    stderrSha256: digest(stderr),
  };
}
function percentile(samples, quantile) {
  const ordered = [...samples].sort((left, right) => left - right);
  return ordered[Math.ceil(quantile * ordered.length) - 1];
}
function stats(samples) {
  return {
    n: samples.length,
    minMs: Number(Math.min(...samples).toFixed(3)),
    medianMs: Number(percentile(samples, 0.5).toFixed(3)),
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
const observations = new Map(routes.map((route) => [route.id, []]));
const metadata = new Map(routes.map((route) => [route.id, []]));
for (let warmup = 0; warmup < 2; warmup += 1) {
  for (const route of routes) run(route);
}
for (let sample = 0; sample < 20; sample += 1) {
  for (const route of routes) {
    const result = run(route);
    observations.get(route.id).push(result.elapsedMs);
    metadata.get(route.id).push({ ...result, elapsedMs: undefined });
  }
}
const fixtureAfter = inventory(sourceFixture);
if (JSON.stringify(fixtureBefore) !== JSON.stringify(fixtureAfter))
  throw new Error("pristine fixture changed during benchmark");
const outputs = routes.map((route) => {
  const samples = observations.get(route.id);
  const variants = [
    ...new Set(metadata.get(route.id).map((item) => JSON.stringify(item))),
  ];
  const exits = [
    ...new Set(metadata.get(route.id).map((item) => item.exitCode)),
  ];
  if (
    variants.length !== 1 ||
    exits.length !== 1 ||
    exits[0] !== route.expectedExit
  )
    throw new Error(
      `${route.id} output or exit was unstable: ${JSON.stringify({ variants: variants.length, exits })}`,
    );
  return {
    id: route.id,
    argv: [
      "node",
      "dist/workflow-cli.js",
      ...route.args,
      "--root",
      route.fixture,
    ],
    expectedExitCode: route.expectedExit,
    statistics: stats(samples),
    samplesMs: samples,
    output: JSON.parse(variants[0]),
  };
});
const result = {
  schemaVersion: 1,
  label,
  capturedAt: new Date().toISOString(),
  revision: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  }).trim(),
  codeState: {
    sourcePaths: [
      "src/workflow-artifacts.ts",
      "src/test/workflow-repair-format.test.ts",
    ],
    stagedDiffSha256: digest(
      execFileSync(
        "git",
        [
          "diff",
          "--cached",
          "--binary",
          "--",
          "src/workflow-artifacts.ts",
          "src/test/workflow-repair-format.test.ts",
        ],
        {
          cwd: repo,
          encoding: "buffer",
        },
      ),
    ),
    unstagedDiffSha256: digest(
      execFileSync(
        "git",
        [
          "diff",
          "--binary",
          "--",
          "src/workflow-artifacts.ts",
          "src/test/workflow-repair-format.test.ts",
        ],
        {
          cwd: repo,
          encoding: "buffer",
        },
      ),
    ),
  },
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
    routeOrder: "sequential round-robin; no concurrent samples",
    timing:
      "fresh Node process, spawn through exit; disposable write-fixture copy excluded",
    writeFixtureRoot: workingWriteFixture,
  },
  fixture: { ...fixtureBefore, unchangedDuringRun: true },
  routes: outputs,
};
writeFileSync(
  join(
    repo,
    `benchmarks/cli/workflow-formatter-targeted-projection-2026-09-29-${label}.json`,
  ),
  `${JSON.stringify(result, null, 2)}\n`,
);
process.stdout.write(
  `${JSON.stringify(
    {
      label,
      fixture: result.fixture,
      routes: outputs.map(({ id, statistics, output }) => ({
        id,
        ...statistics,
        exitCode: output.exitCode,
        stdoutSha256: output.stdoutSha256,
        stderrSha256: output.stderrSha256,
      })),
    },
    null,
    2,
  )}\n`,
);
rmSync(workingWriteFixture, { recursive: true, force: true });
