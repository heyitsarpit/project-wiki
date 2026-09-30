// Measurement instrumentation adapted from the existing repository paper-cut harness; application source is based only on 889d0f2.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
}
const slice = option("--slice", "slice1");
const route = option("--route", "repair-format-write-targeted");
const fraction = Number(option("--fraction", "0.99"));
const sampleCount = 18;
const cumulative = process.argv.includes("--cumulative");
const variants = {
  baseline: option("--baseline", "/private/tmp/spec-paper-cuts-parent"),
  parent: option("--parent", "/private/tmp/spec-paper-cuts-parent"),
  candidate: option("--candidate", root),
};
const output = path.join(
  root,
  "benchmarks/cli/main-effect-bundle-2026-09-30",
  "matched",
);
await mkdir(output, { recursive: true });
const temporary = await mkdtemp(path.join(tmpdir(), "workflow-paper-cuts-"));
const seed = path.join(temporary, "seed");
await mkdir(seed);
const archive = path.join(
  root,
  "benchmarks/cli/fixtures/workflow-cli-bun-packaging-fixture-2026-09-29.tar.gz",
);
execFileSync("tar", ["-xzf", archive, "-C", seed]);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function inventory(directory) {
  const files = [];
  async function visit(current, prefix = "") {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort(
      (a, b) => a.name.localeCompare(b.name, "en"),
    )) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory())
        await visit(path.join(current, entry.name), relative);
      else if (entry.isFile())
        files.push({
          path: relative,
          sha256: hash(await readFile(path.join(current, entry.name))),
        });
    }
  }
  await visit(directory);
  return { files, sha256: hash(JSON.stringify(files)) };
}
const source = {};
for (const [name, directory] of Object.entries(variants)) {
  source[name] = {
    directory,
    revision: execFileSync("git", ["-C", directory, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    source: await inventory(path.join(directory, "src")),
    bundle: await inventory(path.join(directory, "dist/workflow-cli")),
    library: await inventory(path.join(directory, "dist")),
  };
}
const checks = {};
for (const [name, directory] of Object.entries(variants)) {
  {
    checks[name] = (
      await import(
        pathToFileURL(path.join(directory, "dist/checked-repository.js"))
      )
    ).checkRepository;
  }
}
const normalize = (value, directory) =>
  value.replaceAll(directory, "<SCRATCH>");
const fixture = await inventory(seed);
async function invoke(name, label) {
  const scratch = path.join(temporary, label);
  await cp(seed, scratch, { recursive: true });
  const args =
    route === "repair-format-write-targeted"
      ? [
          "repair",
          "format",
          "--write",
          "specs/BenchSpec000A.spec",
          "--json",
          "--root",
          scratch,
        ]
      : route === "repair-format-check"
        ? ["repair", "format", "--check", "--json", "--root", scratch]
        : ["check", "--json", "--root", scratch];
  let cli = path.join(
    variants[name],
    "dist/workflow-cli/workflow-cli-bootstrap.mjs",
  );
  if (cumulative && name === "baseline")
    cli = path.join(variants[name], "dist/workflow-cli/workflow-cli.mjs");
  const start = performance.now();
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: variants[name],
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (part) => {
      stdout += part;
    });
    child.stderr.setEncoding("utf8").on("data", (part) => {
      stderr += part;
    });
    child.once("error", reject);
    child.once("close", (code, signal) =>
      resolve({ code, signal, stdout, stderr, ms: performance.now() - start }),
    );
  });
  assert.equal(result.signal, null);
  assert.equal(result.code, 0, result.stderr);
  const bytes = await inventory(scratch);
  assert.deepEqual(
    bytes.files.map((file) => file.path),
    fixture.files.map((file) => file.path),
  );
  const before = new Map(fixture.files.map((file) => [file.path, file.sha256]));
  for (const file of bytes.files) {
    if (file.path === "specs/BenchSpec000A.spec")
      assert.notEqual(file.sha256, before.get(file.path));
    else
      assert.equal(
        file.sha256,
        before.get(file.path),
        `Unselected file changed: ${file.path}`,
      );
  }
  const checked = normalize(
    JSON.stringify(await checks[name](scratch)),
    scratch,
  );
  const signature = {
    code: result.code,
    stdout: normalize(result.stdout, scratch),
    stderr: normalize(result.stderr, scratch),
    tree: bytes.sha256,
    checked,
  };
  const sample = {
    label,
    variant: name,
    args: args.map((arg) => normalize(arg, scratch)),
    ...result,
    signature,
    files: bytes.files,
  };
  await writeFile(
    path.join(output, `${label}.json`),
    `${JSON.stringify(sample, null, 2)}\n`,
  );
  await rm(scratch, { recursive: true, force: true });
  return sample;
}
const orders = [
  ["baseline", "parent", "candidate"],
  ["parent", "candidate", "baseline"],
  ["candidate", "baseline", "parent"],
  ["baseline", "candidate", "parent"],
  ["candidate", "parent", "baseline"],
  ["parent", "baseline", "candidate"],
];
const startedAt = new Date().toISOString();
source.candidate.packConfiguration = {
  sha256: hash(await readFile(path.join(variants.candidate, "vite.config.ts"))),
};
source.parent.packConfiguration = {
  sha256: hash(await readFile(path.join(variants.parent, "vite.config.ts"))),
};
assert.equal(
  hash(await readFile(archive)),
  "04e62462671d910119a3e3a524ce0b3fdb333eec943a8e59d51fb1e8e0564aef",
);
const runnerHashes = {
  originalHarnessGitRevision: "9ce68f0c2712155880ff848a3ecc15dc29663c91",
  runner: hash(await readFile(fileURLToPath(import.meta.url))),
};
const triads = [];
try {
  for (let iteration = -2; iteration < sampleCount; iteration++) {
    const triad = {
      iteration,
      order: orders[(iteration + 2) % orders.length],
      samples: {},
    };
    for (const name of triad.order)
      triad.samples[name] = await invoke(
        name,
        `${iteration < 0 ? `warm${iteration + 2}` : `pair${iteration + 1}`}-${name}`,
      );
    assert.deepEqual(
      triad.samples.candidate.signature,
      triad.samples.parent.signature,
    );
    assert.deepEqual(
      triad.samples.baseline.signature,
      triad.samples.parent.signature,
    );
    if (iteration >= 0) triads.push(triad);
    await writeFile(
      path.join(output, "partial.json"),
      `${JSON.stringify({ startedAt, source, fixture, route, triads }, null, 2)}\n`,
    );
  }
  const median = (values) => {
    const ordered = [...values].sort((a, b) => a - b);
    return (
      (ordered[Math.floor((ordered.length - 1) / 2)] +
        ordered[Math.ceil((ordered.length - 1) / 2)]) /
      2
    );
  };
  const p95 = (values) =>
    [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
  const summary = {};
  for (const name of Object.keys(variants)) {
    const values = triads.map((triad) => triad.samples[name].ms);
    summary[name] = { p50Ms: median(values), p95Ms: p95(values) };
  }
  const ratios = triads.map(
    (triad) => triad.samples.parent.ms / triad.samples.candidate.ms,
  );
  const cumulativePairedRatio = median(
    triads.map(
      (triad) => triad.samples.baseline.ms / triad.samples.candidate.ms,
    ),
  );
  const passed =
    (cumulative
      ? summary.candidate.p50Ms <= 284.379 && cumulativePairedRatio >= 10
      : summary.candidate.p50Ms <= summary.parent.p50Ms * fraction) &&
    summary.candidate.p95Ms <= summary.parent.p95Ms;
  const positionCounts = Object.fromEntries(
    Object.keys(variants).map((name) => [name, [0, 0, 0]]),
  );
  for (const triad of triads)
    for (const [position, name] of triad.order.entries())
      positionCounts[name][position]++;
  for (const counts of Object.values(positionCounts))
    assert.deepEqual(counts, [6, 6, 6]);
  const report = {
    schemaVersion: 1,
    slice,
    route,
    startedAt,
    endedAt: new Date().toISOString(),
    runtime: process.version,
    platform: process.platform,
    arch: process.arch,
    source,
    runnerHashes,
    fixture,
    warmupsPerVariant: 2,
    samples: sampleCount,
    positionCounts,
    triads,
    summary,
    medianPairedRatio: median(ratios),
    cumulativePairedRatio: cumulative ? cumulativePairedRatio : null,
    fasterPairs: ratios.filter((ratio) => ratio > 1).length,
    gate: {
      candidateP50FractionOfParent: fraction,
      candidateP95NoWorseThanParent: true,
      exactParity: true,
      passed,
      cumulativeP50LimitMs: cumulative ? 284.379 : null,
      cumulativePairedRatioMinimum: cumulative ? 10 : null,
    },
  };
  await writeFile(
    path.join(output, "results.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  );
  await writeFile(
    path.join(output, "samples.csv"),
    `iteration,order,variant,ms,exit,tree_sha256\n${triads.flatMap((triad) => triad.order.map((name) => `${triad.iteration},${triad.order.join("-")},${name},${triad.samples[name].ms},${triad.samples[name].code},${triad.samples[name].signature.tree}`)).join("\n")}\n`,
  );
  await writeFile(
    path.join(output, "report.md"),
    `# ${slice}: ${route}\n\nStarted ${startedAt}; ${process.version}, ${process.platform}/${process.arch}. Two warmups per variant, 18 measured triads: three complete six-order cycles, actual position counts 6/6/6 for every variant. Arithmetic median and nearest-rank p95. ${route.startsWith("workspace-") ? "Timing covers the named workspace operation only; process startup, initial index, fixture writes and verification are excluded." : "Setup, byte inventories and full-check semantic comparisons are outside the timed spawn-to-exit interval."}\n\n| Variant | p50 ms | p95 ms |\n| --- | ---: | ---: |\n${Object.entries(
      summary,
    )
      .map(
        ([name, timing]) =>
          `| ${name} | ${timing.p50Ms.toFixed(3)} | ${timing.p95Ms.toFixed(3)} |`,
      )
      .join(
        "\n",
      )}\n\nMedian paired parent/candidate ratio ${median(ratios).toFixed(4)}; faster in ${ratios.filter((ratio) => ratio > 1).length}/18 pairs. Exact normalized exit/stdout/stderr, complete file-byte inventory and full-check result parity in all triads. ${cumulative ? `Strict cumulative gate: p50 ≤284.379 ms, median paired baseline/candidate ≥10× (observed ${cumulativePairedRatio.toFixed(4)}×), p95 ≤matched parent.` : `Standalone gate: p50 ≤${fraction}× matched parent and p95 ≤parent.`} **${passed ? "PASS" : "DEFER"}**. Source/bundle hashes and raw invocation outputs are in [results.json](results.json); [CSV](samples.csv). ${cumulative ? "One targeted-write route only; no aggregate claim." : "No cumulative or aggregate claim. Standalone gate status is recorded separately from provisional stack retention."}\n`,
  );
  console.log(
    JSON.stringify({
      slice,
      route,
      summary,
      medianPairedRatio: median(ratios),
      passed,
    }),
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
