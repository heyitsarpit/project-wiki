import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { performance } from "node:perf_hooks";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const artifactRepositoryRoot = resolve(scriptDirectory, "../..");
const repositoryRoot = process.argv[2]
  ? resolve(process.argv[2])
  : artifactRepositoryRoot;
const outputStem = "workflow-cli-bun-packaging-2026-09-30-current";
const outputJson = join(scriptDirectory, outputStem + ".json");
const outputCsv = join(scriptDirectory, outputStem + ".csv");
const outputReport = join(scriptDirectory, outputStem + ".md");
const fixtureArgument = process.argv[3] ? resolve(process.argv[3]) : undefined;
const fixtureRoot = fixtureArgument ?? mkdtempSync(join(tmpdir(), "workflow-cli-bun-fixture-"));
const ownsFixture = fixtureArgument === undefined;
const fixtureArchive = join(
  scriptDirectory,
  "fixtures",
  "workflow-cli-bun-packaging-fixture-2026-09-29.tar.gz",
);
const sampleCount = Number(process.env.WORKFLOW_BUN_SAMPLES ?? "30");
const warmupCount = Number(process.env.WORKFLOW_BUN_WARMUPS ?? "2");
const expectedRevision = "8952b6ba97a61c3d3ff8a1955fe250d7cc9ac36f";
const expectedFixture = {
  files: 69,
  sha256: "35cb4811bd108c645a3842884f6dddfa9ae6f5ccdb031056f6f3c7f483d0be33",
};
const bunDirectory = join(repositoryRoot, "dist", "bun-packaging-benchmark");

if (!Number.isInteger(sampleCount) || sampleCount < 20) {
  throw new Error(
    "Usage: node benchmarks/cli/workflow-cli-bun-packaging-2026-09-29.mjs [SOURCE_REPOSITORY_ROOT [FIXTURE_ROOT]] (WORKFLOW_BUN_SAMPLES must be at least 20)",
  );
}

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function inventory(root) {
  const files = [];
  function walk(directory, prefix = "") {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if ([".git", "node_modules", "dist"].includes(entry.name)) continue;
      const filePath = prefix ? prefix + "/" + entry.name : entry.name;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) walk(absolute, filePath);
      else if (entry.isFile())
        files.push({ filePath, bytes: readFileSync(absolute) });
    }
  }
  walk(root);
  files.sort((left, right) =>
    left.filePath < right.filePath ? -1 : left.filePath > right.filePath ? 1 : 0,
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

function treeInventory(root) {
  const files = [];
  function walk(directory, prefix = "") {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const filePath = prefix ? prefix + "/" + entry.name : entry.name;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) walk(absolute, filePath);
      else if (entry.isFile())
        files.push({ filePath, bytes: readFileSync(absolute) });
    }
  }
  walk(root);
  files.sort((left, right) =>
    left.filePath < right.filePath ? -1 : left.filePath > right.filePath ? 1 : 0,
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

function commandResult(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repositoryRoot,
    env: options.env ?? process.env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  return {
    command: [command, ...args],
    exitCode:
      result.status ?? (result.signal ? "signal:" + result.signal : null),
    error: result.error ? String(result.error) : undefined,
    stdout,
    stderr,
    stdoutSha256: digest(stdout),
    stderrSha256: digest(stderr),
  };
}

if (ownsFixture) {
  const extraction = commandResult("tar", ["-xzf", fixtureArchive, "-C", fixtureRoot]);
  if (extraction.exitCode !== 0)
    throw new Error("could not extract pinned fixture: " + extraction.stderr);
}

function tryBuild(id, args) {
  const result = commandResult("bun", args, { cwd: repositoryRoot });
  const artifact = args[args.indexOf("--outfile") + 1];
  const artifactPath = resolve(repositoryRoot, artifact);
  const exists = result.exitCode === 0 && statSync(artifactPath).isFile();
  return {
    id,
    command: ["bun", ...args],
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr.slice(0, 6000),
    stderrSha256: result.stderrSha256,
    supported: exists,
    binaryPath: exists ? artifactPath : undefined,
    bytes: exists ? statSync(artifactPath).size : undefined,
    sha256: exists ? digest(readFileSync(artifactPath)) : undefined,
  };
}

function percentile(samples, quantile) {
  const ordered = [...samples].sort((left, right) => left - right);
  return ordered[Math.ceil(quantile * ordered.length) - 1];
}

function median(samples) {
  const ordered = [...samples].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 1
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

function statistics(samples) {
  const values = samples.map((sample) => sample.elapsedMs);
  return {
    n: values.length,
    minMs: Number(Math.min(...values).toFixed(3)),
    medianMs: Number(median(values).toFixed(4)),
    p95Ms: Number(percentile(values, 0.95).toFixed(3)),
    maxMs: Number(Math.max(...values).toFixed(3)),
  };
}

function shuffle(values, seed) {
  const copy = [...values];
  let state = seed >>> 0;
  for (let index = copy.length - 1; index > 0; index -= 1) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const other = state % (index + 1);
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

function sameOutput(left, right) {
  return (
    left.exitCode === right.exitCode &&
    left.stdoutSha256 === right.stdoutSha256 &&
    left.stderrSha256 === right.stderrSha256
  );
}

function run(variant, route, env = process.env) {
  const command = variant.command;
  const args = [...variant.prefixArgs, ...route.args];
  const start = performance.now();
  const result = spawnSync(command, args, {
    cwd: fixtureRoot,
    env,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const elapsedMs = Number((performance.now() - start).toFixed(3));
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  return {
    elapsedMs,
    exitCode:
      result.status ?? (result.signal ? "signal:" + result.signal : null),
    error: result.error ? String(result.error) : undefined,
    stdoutBytes: Buffer.byteLength(stdout),
    stderrBytes: Buffer.byteLength(stderr),
    stdoutSha256: digest(stdout),
    stderrSha256: digest(stderr),
    stdout,
    stderr,
  };
}

function csvCell(value) {
  const text = value === undefined || value === null ? "" : String(value);
  return /[",\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

function localIst(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
    .format(date)
    .replace(", ", " ");
}

function shortPlatformVersion() {
  if (platform() !== "darwin") return release();
  const result = commandResult("sw_vers", ["-productVersion"]);
  return result.stdout.trim() || release();
}

const runtimeSourcePaths = [
  "src",
  "package.json",
  "nub.lock",
  "langium-config.json",
  "tsconfig.json",
  "vite.config.ts",
];
const runtimeSourceDiff = commandResult("git", [
  "diff",
  "--quiet",
  expectedRevision,
  "--",
  ...runtimeSourcePaths,
]);
if (runtimeSourceDiff.exitCode !== 0)
  throw new Error(
    "runtime source must match pinned commit " + expectedRevision,
  );
const runtimeSourceStatus = commandResult("git", [
  "status",
  "--porcelain",
  "--untracked-files=all",
  "--",
  ...runtimeSourcePaths,
]);
if (runtimeSourceStatus.stdout.trim())
  throw new Error("runtime source changes are not allowed during timing");
const fixtureBefore = inventory(fixtureRoot);
if (
  fixtureBefore.files !== expectedFixture.files ||
  fixtureBefore.sha256 !== expectedFixture.sha256
)
  throw new Error("fixture identity mismatch: " + JSON.stringify(fixtureBefore));

const cliEntry = join(repositoryRoot, "dist", "workflow-cli", "workflow-cli-bootstrap.mjs");
if (!statSync(cliEntry).isFile())
  throw new Error("packed Node CLI missing; run `nub run prepack` first");

rmSync(bunDirectory, { recursive: true, force: true });
mkdirSync(bunDirectory, { recursive: true });
const defaultBinary = join(bunDirectory, "workflow-bun-compile");
const jitBinary = join(bunDirectory, "workflow-bun-jit2");
const bytecodeBinary = join(bunDirectory, "workflow-bun-bytecode");
const orderBinary = join(bunDirectory, "workflow-bun-bytecode-order");
const routes = [
  { id: "help", label: "--help", args: ["--help"], expectedExitCode: 0 },
  {
    id: "status",
    label: "query list task --status open --json",
    args: ["query", "list", "task", "--status", "open", "--json", "--root", fixtureRoot],
    expectedExitCode: 0,
  },
  {
    id: "check",
    label: "check --json (no-daemon specd fallback)",
    args: ["check", "--json", "--root", fixtureRoot],
    expectedExitCode: 0,
  },
  {
    id: "refs",
    label: "repair migrate spec-refs --dry-run --json",
    args: ["repair", "migrate", "spec-refs", "--dry-run", "--json", "--root", fixtureRoot],
    expectedExitCode: 0,
  },
];

const buildRecords = [
  tryBuild("bun-compile", [
    "build",
    "--compile",
    relative(repositoryRoot, cliEntry),
    "--outfile",
    relative(repositoryRoot, defaultBinary),
  ]),
  tryBuild("bun-compile-jit-policy-2", [
    "build",
    "--compile",
    "--compile-jit-policy=2",
    relative(repositoryRoot, cliEntry),
    "--outfile",
    relative(repositoryRoot, jitBinary),
  ]),
  tryBuild("bun-compile-bytecode", [
    "build",
    "--compile",
    "--bytecode",
    relative(repositoryRoot, cliEntry),
    "--outfile",
    relative(repositoryRoot, bytecodeBinary),
  ]),
];

const bytecodeProfileRuns = [];
const profilePaths = [];
let orderBuild;
const orderCommand = [
  "build",
  "--compile",
  "--bytecode",
  "--bytecode-order=<profiles recorded from all four CLI workloads>",
  relative(repositoryRoot, cliEntry),
  "--outfile",
  relative(repositoryRoot, orderBinary),
];
if (buildRecords[2].supported) {
  const bytecodeVariant = {
    id: "bun-compile-bytecode-profile-source",
    command: bytecodeBinary,
    prefixArgs: [],
  };
  for (const route of routes) {
    const profilePath = join(bunDirectory, `workflow-bytecode-order-${route.id}.profile`);
    const result = run(bytecodeVariant, route, {
      ...process.env,
      BUN_BYTECODE_ORDER_OUT: profilePath,
    });
    let profile;
    try {
      const details = statSync(profilePath);
      if (details.isFile() && details.size > 0) {
        const bytes = readFileSync(profilePath);
        profile = {
          path: profilePath,
          bytes: details.size,
          sha256: digest(bytes),
        };
        profilePaths.push(profilePath);
      }
    } catch {}
    bytecodeProfileRuns.push({ routeId: route.id, ...result, profile });
  }
  if (profilePaths.length > 0) {
    const profileArgument = profilePaths
      .map((profilePath) => relative(repositoryRoot, profilePath))
      .join(",");
    orderBuild = tryBuild("bun-compile-bytecode-order-profile", [
      "build",
      "--compile",
      "--bytecode",
      "--bytecode-order=" + profileArgument,
      relative(repositoryRoot, cliEntry),
      "--outfile",
      relative(repositoryRoot, orderBinary),
    ]);
  } else {
    orderBuild = {
      id: "bun-compile-bytecode-order-profile",
      command: ["bun", ...orderCommand],
      exitCode: "blocked: no bytecode-order profile was produced",
      stdout: "",
      stderr: "The bytecode executable produced no usable workload profiles.",
      stderrSha256: digest("The bytecode executable produced no usable workload profiles."),
      supported: false,
    };
  }
} else {
  orderBuild = {
    id: "bun-compile-bytecode-order-profile",
    command: ["bun", ...orderCommand],
    exitCode: "blocked: --compile --bytecode build failed",
    stdout: "",
    stderr: "Bytecode-order profile generation requires the bytecode executable, which was not produced.",
    stderrSha256: digest("Bytecode-order profile generation requires the bytecode executable, which was not produced."),
    supported: false,
  };
}
buildRecords.push(orderBuild);

const variants = [
  {
    id: "node",
    label: "Node packed CLI",
    command: process.execPath,
    prefixArgs: [cliEntry],
    supported: true,
  },
  {
    id: "bun-run",
    label: "Bun running packed Node-targeted CLI",
    command: "bun",
    prefixArgs: [cliEntry],
    supported: true,
  },
  {
    id: "bun-compile",
    label: "Bun standalone compile, default JIT policy",
    command: defaultBinary,
    prefixArgs: [],
    supported: buildRecords[0].supported,
  },
  {
    id: "bun-compile-jit-policy-2",
    label: "Bun standalone compile, JIT policy 2",
    command: jitBinary,
    prefixArgs: [],
    supported: buildRecords[1].supported,
  },
  {
    id: "bun-compile-bytecode",
    label: "Bun standalone compile with bytecode",
    command: bytecodeBinary,
    prefixArgs: [],
    supported: buildRecords[2].supported,
  },
  {
    id: "bun-compile-bytecode-order-profile",
    label: "Bun standalone compile with bytecode ordered from all four workload profiles",
    command: orderBinary,
    prefixArgs: [],
    supported: buildRecords[3].supported,
  },
];

const smokeResults = Object.fromEntries(
  variants.map((variant) => [variant.id, Object.fromEntries(routes.map((route) => [route.id, undefined]))]),
);
for (const route of routes) {
  const baseline = run(variants[0], route);
  smokeResults.node[route.id] = {
    expectedExit: baseline.exitCode === route.expectedExitCode,
    exactParity: baseline.exitCode === route.expectedExitCode,
    ...baseline,
  };
  if (baseline.exitCode !== route.expectedExitCode) {
    throw new Error(
      `Node smoke failed for ${route.id}: exit=${baseline.exitCode}, stderr=${baseline.stderr}`,
    );
  }
  for (const variant of variants.slice(1)) {
    if (!variant.supported) continue;
    const result = run(variant, route);
    smokeResults[variant.id][route.id] = {
      expectedExit: result.exitCode === route.expectedExitCode,
      exactParity: sameOutput(result, baseline),
      ...result,
    };
  }
}

process.stdout.write(
  "Smoke parity complete; timed samples will run only for routes with exact exit/stdout/stderr parity.\n",
);

const measurements = Object.fromEntries(
  variants.map((variant) => [
    variant.id,
    Object.fromEntries(routes.map((route) => [route.id, []])),
  ]),
);
const startedAt = new Date();
for (const route of routes) {
  for (let warmup = 0; warmup < warmupCount; warmup += 1) {
    for (const variant of shuffle(variants, warmup + route.id.length * 101)) {
      if (variant.supported && smokeResults[variant.id][route.id]?.exactParity)
        run(variant, route);
    }
  }
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const order = shuffle(variants, sample + route.id.length * 1009 + 73);
    for (const variant of order) {
      if (
        !variant.supported ||
        !smokeResults[variant.id][route.id]?.exactParity
      )
        continue;
      measurements[variant.id][route.id].push({
        sample: sample + 1,
        ...run(variant, route),
      });
    }
  }
}
const finishedAt = new Date();
const runtimeSourceDiffAfter = commandResult("git", [
  "diff",
  "--quiet",
  expectedRevision,
  "--",
  ...runtimeSourcePaths,
]);
const runtimeSourceStatusAfter = commandResult("git", [
  "status",
  "--porcelain",
  "--untracked-files=all",
  "--",
  ...runtimeSourcePaths,
]);
if (
  runtimeSourceDiffAfter.exitCode !== 0 ||
  runtimeSourceStatusAfter.stdout.trim()
)
  throw new Error("runtime source changed during benchmark");
const fixtureAfter = inventory(fixtureRoot);
if (JSON.stringify(fixtureBefore) !== JSON.stringify(fixtureAfter))
  throw new Error("fixture changed during benchmark");

const bunRuntimeVersions = JSON.parse(
  commandResult("bun", ["-e", "console.log(JSON.stringify(process.versions))"]).stdout.trim(),
);

const summaries = [];
for (const route of routes) {
  const baseline = measurements.node[route.id];
  for (const variant of variants) {
    const samples = measurements[variant.id][route.id];
    const paritySamples = samples.reduce((count, sample, index) =>
      count + (sameOutput(sample, baseline[index]) ? 1 : 0), 0);
    const expectedExitSamples = samples.filter(
      (sample) => sample.exitCode === route.expectedExitCode,
    ).length;
    const binaryProduced = variant.supported;
    const parity = binaryProduced && samples.length === sampleCount && paritySamples === sampleCount;
    const stats = samples.length ? statistics(samples) : undefined;
    const baselineStats = baseline.length ? statistics(baseline) : undefined;
    summaries.push({
      variantId: variant.id,
      routeId: route.id,
      route: route.label,
      binaryProduced,
      n: samples.length,
      medianMs: stats?.medianMs,
      p95Ms: stats?.p95Ms,
      minMs: stats?.minMs,
      maxMs: stats?.maxMs,
      paritySamples,
      expectedExitSamples,
      smokeExactParity: smokeResults[variant.id][route.id]?.exactParity ?? false,
      smokeExpectedExit: smokeResults[variant.id][route.id]?.expectedExit ?? false,
      exactParity: parity,
      speedupN: parity && stats && baselineStats
        ? Number((baselineStats.medianMs / stats.medianMs).toFixed(4))
        : undefined,
    });
  }
}

const topLevelProbes = [];
for (const commandName of ["status", "refs"]) {
  for (const variant of variants.slice(0, 2)) {
    const route = { args: [commandName, "--root", fixtureRoot] };
    topLevelProbes.push({
      variantId: variant.id,
      commandName,
      ...run(variant, route),
    });
  }
}

const metadata = {
  schemaVersion: 1,
  benchmark: outputStem,
  sourceRevision: expectedRevision,
  sourceRevisionShort: expectedRevision.slice(0, 7),
  runStartedAtUtc: startedAt.toISOString(),
  runStartedAtIst: localIst(startedAt),
  runFinishedAtUtc: finishedAt.toISOString(),
  runFinishedAtIst: localIst(finishedAt),
  repositoryRoot,
  benchmarkScriptRoot: artifactRepositoryRoot,
  runtimeSourcePaths,
  fixture: {
    root: fixtureRoot,
    before: fixtureBefore,
    after: fixtureAfter,
    archive: relative(scriptDirectory, fixtureArchive),
    archiveSha256: digest(readFileSync(fixtureArchive)),
    extractedFromArchive: ownsFixture,
  },
  environment: {
    node: process.version,
    nodeVersions: process.versions,
    nodeExecutable: process.execPath,
    bunVersion: commandResult("bun", ["--version"]).stdout.trim(),
    bunRevision: commandResult("bun", ["--revision"]).stdout.trim(),
    bunRuntimeVersions,
    nubVersion: commandResult("nub", ["--version"]).stdout.trim(),
    platform: platform(),
    osRelease: release(),
    osVersion: shortPlatformVersion(),
    architecture: arch(),
    cpu: cpus()[0]?.model,
    logicalCpuCount: cpus().length,
    nodeOptions: process.env.NODE_OPTIONS ?? "",
    bunOptions: process.env.BUN_OPTIONS ?? "",
  },
  parameters: { sampleCount, warmupCount, timing: "fresh process per sample" },
  cli: {
    entry: relative(repositoryRoot, cliEntry),
    entrySha256: digest(readFileSync(cliEntry)),
    packedTree: treeInventory(dirname(cliEntry)),
  },
  buildRecords,
  bytecodeProfileRuns,
  variants: variants.map((variant) => ({
    id: variant.id,
    label: variant.label,
    binaryProduced: variant.supported,
    command: [variant.command, ...variant.prefixArgs],
  })),
  routes: routes.map(({ id, label, args, expectedExitCode }) => ({
    id,
    label,
    args,
    expectedExitCode,
  })),
  summaries,
  smokeResults,
  unsupportedRouteProbes: topLevelProbes,
  measurements,
};

writeFileSync(outputJson, JSON.stringify(metadata, null, 2) + "\n");
const csvHeader = [
  "variant_id",
  "route_id",
  "binary_produced",
  "samples",
  "median_ms",
  "p95_ms",
  "min_ms",
  "max_ms",
  "speedup_nx",
  "exact_parity",
  "smoke_exact_parity",
  "smoke_expected_exit",
  "exact_parity_samples",
  "expected_exit_samples",
];
const csvRows = summaries.map((summary) => [
  summary.variantId,
  summary.routeId,
  summary.binaryProduced,
  summary.n,
  summary.medianMs,
  summary.p95Ms,
  summary.minMs,
  summary.maxMs,
  summary.speedupN,
  summary.exactParity,
  summary.smokeExactParity,
  summary.smokeExpectedExit,
  summary.paritySamples + "/" + sampleCount,
  summary.expectedExitSamples + "/" + sampleCount,
]);
writeFileSync(
  outputCsv,
  [csvHeader, ...csvRows].map((row) => row.map(csvCell).join(",")).join("\n") + "\n",
);

const reportVariants = [
  ["bun-run", "Bun run"],
  ["bun-compile", "Compile"],
  ["bun-compile-bytecode", "Bytecode"],
  ["bun-compile-bytecode-order-profile", "Bytecode order"],
  ["bun-compile-jit-policy-2", "JIT policy 2"],
];
function measurementCell(summary) {
  if (summary.n === 0) {
    const smoke = metadata.smokeResults[summary.variantId][summary.routeId];
    if (!summary.binaryProduced) {
      const build = buildRecords.find((record) => record.id === summary.variantId);
      return "n/a (build/profile unavailable: " + (build?.exitCode ?? "not built") + ")";
    }
    return "n/a (smoke parity: " + (smoke?.exactParity ? "yes" : "no") + "; exit " + (smoke?.exitCode ?? "not run") + ")";
  }
  return summary.medianMs + " ms" + (summary.exactParity
    ? " (" + summary.speedupN + "x)"
    : " (no exact parity)");
}
const routeRows = routes.map((route) => {
  const node = summaries.find((item) => item.variantId === "node" && item.routeId === route.id);
  const cells = reportVariants.map(([variantId]) =>
    measurementCell(summaries.find((item) => item.variantId === variantId && item.routeId === route.id)),
  );
  return "| " + route.label + " | " + node.medianMs + " ms | " + cells.join(" | ") + " |";
});
const bunRunRows = summaries.filter((summary) => summary.variantId === "bun-run");
const allBunRunRoutesMatch = bunRunRows.every((summary) => summary.exactParity);
const compiledBuilds = buildRecords.map((record) =>
  "| `" + record.id + "` | " + record.exitCode + " | " + (record.supported ? record.bytes + " bytes" : "not produced") + " |",
);
const nativeRouteSmoke = metadata.smokeResults["bun-run"].refs;
const bunRunCompatibility = allBunRunRoutesMatch
  ? "Bun execution matched the Node CLI exactly on all four route workloads."
  : "Defer Bun runtime adoption: at least one Bun route failed exit/stdout/stderr parity. The refs smoke result is recorded in JSON (exit " + nativeRouteSmoke.exitCode + "; stderr SHA-256 " + nativeRouteSmoke.stderrSha256 + ").";
const packageJson = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8"));
const report = [
  "# Bun packaging benchmark — current source (2026-09-30)",
  "",
  "## Recommendation",
  "",
  bunRunCompatibility,
  "",
  "## Measurements",
  "",
  "Timing start: " + metadata.runStartedAtIst + " IST; source commit: `" + expectedRevision + "`; fixture: `" + fixtureRoot + "` (" + fixtureBefore.files + " files, SHA-256 `" + fixtureBefore.sha256 + "`).",
  "",
  "| Route | Node | Bun run | Compile | Bytecode | Bytecode order | JIT policy 2 |",
  "|---|---:|---:|---:|---:|---:|---:|",
  ...routeRows,
  "",
  "Speedup appears only when all 30 timed invocations match the corresponding Node output exactly by exit code, stdout hash, and stderr hash. Mismatched or unavailable routes have no timing samples. Raw JSON stores smoke outputs, build logs, profiles, and each timed invocation; CSV stores per-route summaries.",
  "",
  "## Method and environment",
  "",
  "- Node `" + metadata.environment.node + "`; Bun `" + metadata.environment.bunVersion + "` (`" + metadata.environment.bunRevision + "`); Nub `" + metadata.environment.nubVersion + "`.",
  "- " + metadata.environment.osVersion + " (" + metadata.environment.platform + " " + metadata.environment.architecture + "), " + metadata.environment.cpu + ", " + metadata.environment.logicalCpuCount + " logical CPUs.",
  "- Locked runtime dependencies: Effect `" + packageJson.dependencies.effect + "`, Langium `" + packageJson.dependencies.langium + "`, and native `fs-ext` `" + packageJson.dependencies["fs-ext"] + "`. Node reports module ABI `" + metadata.environment.nodeVersions.modules + "`; Bun reports Node compatibility ABI `" + metadata.environment.bunRuntimeVersions.modules + "`. Refs parity and the native addon's loader error determine whether Bun can use this dependency here.",
  "- Bun's official docs list platform-specific macOS, Linux, and Windows binaries. This run executes only macOS " + metadata.environment.osVersion + " arm64; supported Bun targets do not establish cross-platform compatibility of this CLI or `fs-ext`.",
  "- Packed CLI entry SHA-256 `" + metadata.cli.entrySha256 + "`; packed tree SHA-256 `" + metadata.cli.packedTree.sha256 + "` (" + metadata.cli.packedTree.files + " files). Source paths were pinned to `" + expectedRevision + "`.",
  "- " + sampleCount + " fresh-process samples and " + warmupCount + " unrecorded warmups for each route/mode whose smoke output had exact parity. Variants were deterministically shuffled within each route/sample block. Median is the arithmetic mean of the middle pair for even N; p95 is nearest rank `ceil(0.95*N)`. Timings include process startup and exit.",
  "- Workloads: `--help`; `query list task --status open --json`; `check --json` with no daemon (specd connection attempt then local fallback); `repair migrate spec-refs --dry-run --json`. All repository routes use the same immutable 69-file fixture. Refs is a dry run.",
  "- The fixture stayed unchanged, but OS page cache is shared. This measures fresh processes, not cold disk cache. No cross-platform or release-build measurement is implied.",
  "",
  "## Variant compatibility",
  "",
  "| Build variant | Result | Size |",
  "|---|---|---:|",
  ...compiledBuilds,
  "",
  "Bun bytecode-order profiling follows Bun's documented sequence: build bytecode, run each benchmark route with `BUN_BYTECODE_ORDER_OUT`, then rebuild with the resulting profiles. If the bytecode build fails, profiling and the ordered build are marked blocked; no profile or timing samples are invented.",
  "",
  "## Reproduction",
  "",
  "The runner pins runtime source paths to `" + expectedRevision + "` and extracts the committed fixture archive by default, verifying its content hash before smoke checks and timing.",
  "",
  "```sh",
  "nub install",
  "nub run prepack",
  "node benchmarks/cli/workflow-cli-bun-packaging-2026-09-30-current.mjs",
  "```",
  "",
  "The report, JSON, and CSV are written beside the runner. The fixture archive SHA-256 is `" + digest(readFileSync(fixtureArchive)) + "`.",
  "",
  "`WORKFLOW_BUN_SAMPLES` may raise the sample count (minimum 20); `WORKFLOW_BUN_WARMUPS` controls warmups. Build binaries and profiles are written only beneath ignored `dist/bun-packaging-benchmark/`.",
  "",
  "## Sources",
  "",
  "- Bun runtime and direct TypeScript/JavaScript execution: [Bun Runtime](https://bun.sh/docs/runtime).",
  "- Bun standalone compile, bytecode-order profile workflow, and JIT policy: [Bun Executables](https://bun.sh/docs/bundler/executables).",
  "- Bun installation and supported platform matrix: [Bun Installation](https://bun.sh/docs/installation).",
  "- `fs-ext` 2.1.1 native locking API: [fs-ext package](https://www.npmjs.com/package/fs-ext?activeTab=code).",
  "- Version pin: [Bun v1.4.2 release](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.2).",
  "",
].join("\n");
writeFileSync(outputReport, report);

process.stdout.write(
  JSON.stringify(
    {
      runStartedAtIst: metadata.runStartedAtIst,
      sampleCount,
      outputJson,
      outputCsv,
      outputReport,
      summaries: summaries.map(({ variantId, routeId, binaryProduced, n, medianMs, p95Ms, exactParity, speedupN }) => ({
        variantId,
        routeId,
        binaryProduced,
        n,
        medianMs,
        p95Ms,
        exactParity,
        speedupN,
      })),
    },
    null,
    2,
  ) + "\n",
);
