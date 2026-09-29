#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  mkdtemp,
  realpath,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";

const scriptPath = fileURLToPath(import.meta.url);
const benchmarkDirectory = dirname(scriptPath);
const repositoryRoot = resolve(benchmarkDirectory, "../..");
const outputBase = "workflow-specd-cli-check-2026-09-30";
const baselineCommit = "c05a10840e897fe0afee586d627de342b24d4f74";
const fixtureName = "workflow-cli-bun-packaging-fixture-2026-09-29.tar.gz";
const fixtureArchive = join(benchmarkDirectory, "fixtures", fixtureName);
const warmupRuns = 2;
const measuredRuns = 12;
const timeoutMs = 30_000;
const candidateCodeFiles = [
  "docs/specd-rpc.md",
  "src/specd-client.ts",
  "src/specd-server.ts",
  "src/specd-workflow-application.ts",
  "src/test/specd-rpc-transport.test.ts",
  "src/test/workflow-cli-daemon.test.ts",
  "src/workflow-cli.ts",
  "src/workflow-cli/commands/check.ts",
  "src/workflow-workspace.ts",
  "benchmarks/cli/workflow-specd-cli-check-2026-09-30.mjs",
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

function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

function median(values) {
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

function nearestRank(values, percentile) {
  const ordered = [...values].sort((left, right) => left - right);
  return ordered[Math.max(0, Math.ceil(percentile * ordered.length) - 1)];
}

function summarize(values) {
  return {
    samples: values.length,
    medianMs: median(values),
    p95Ms: nearestRank(values, 0.95),
  };
}

async function fileSha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function sourceFingerprint() {
  const hash = createHash("sha256");
  for (const path of candidateCodeFiles) {
    hash.update(path).update("\0");
    hash.update(await readFile(join(repositoryRoot, path))).update("\0");
  }
  return hash.digest("hex");
}

function gitRevision() {
  return execFileSync("git", ["-C", repositoryRoot, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
}

async function buildBaseline(baselineRoot) {
  const archive = execFileSync(
    "git",
    ["-C", repositoryRoot, "archive", "--format=tar", baselineCommit],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  execFileSync("tar", ["-xf", "-", "-C", baselineRoot], {
    input: archive,
  });
  await symlink(
    join(repositoryRoot, "node_modules"),
    join(baselineRoot, "node_modules"),
    "dir",
  );
  execFileSync("nub", ["run", "build"], {
    cwd: baselineRoot,
    stdio: "inherit",
    timeout: 120_000,
  });
}

function spawnCapture(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk.toString("utf8")));
  child.stderr.on("data", (chunk) => (stderr += chunk.toString("utf8")));
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  const started = performance.now();
  return new Promise((resolvePromise, reject) => {
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (exitCode, signal) => {
      clearTimeout(timer);
      resolvePromise({
        elapsedMs: performance.now() - started,
        exitCode,
        signal,
        stdout,
        stderr,
      });
    });
  });
}

async function invokeCli(cliPath, root) {
  return spawnCapture(
    process.execPath,
    [cliPath, "check", "--root", root, "--json"],
    {
      cwd: root,
    },
  );
}

async function startDaemon(root) {
  const entrypoint = join(repositoryRoot, "dist/specd-main.js");
  const child = spawn(process.execPath, [entrypoint, root], {
    cwd: repositoryRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk.toString("utf8")));
  const ready = await new Promise((resolvePromise, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`specd readiness timed out: ${stderr}`)),
      15_000,
    );
    lines.once("line", (line) => {
      clearTimeout(timer);
      try {
        const record = JSON.parse(line);
        assert.equal(record.ready, true);
        resolvePromise(record);
      } catch (error) {
        reject(error);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`specd exited before ready (${code}): ${stderr}`));
    });
  });
  return { child, lines, ready };
}

async function stopDaemon(daemon) {
  if (daemon.child.exitCode !== null || daemon.child.signalCode !== null)
    return;
  daemon.child.kill("SIGTERM");
  await new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      daemon.child.kill("SIGKILL");
      reject(new Error("specd did not exit within five seconds."));
    }, 5_000);
    daemon.child.once("exit", () => {
      clearTimeout(timer);
      resolvePromise();
    });
  });
  daemon.lines.close();
}

function sameOutput(left, right) {
  return (
    left.exitCode === right.exitCode &&
    left.signal === right.signal &&
    left.stdout === right.stdout &&
    left.stderr === right.stderr
  );
}

function sampleRecord(iteration, warmup, variant, result, baseline) {
  const parity = sameOutput(result, baseline);
  assert.equal(result.signal, null, `${variant} exited by signal`);
  assert.equal(result.exitCode, baseline.exitCode, `${variant} exit parity`);
  assert.equal(result.stdout, baseline.stdout, `${variant} stdout parity`);
  assert.equal(result.stderr, baseline.stderr, `${variant} stderr parity`);
  return {
    iteration,
    warmup,
    variant,
    elapsedMs: result.elapsedMs,
    exitCode: result.exitCode,
    signal: result.signal,
    stdoutBytes: Buffer.byteLength(result.stdout),
    stdoutSha256: digest(result.stdout),
    stderrBytes: Buffer.byteLength(result.stderr),
    stderrSha256: digest(result.stderr),
    exactOutputParity: parity,
  };
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function renderCsv(samples) {
  const headers = [
    "iteration",
    "warmup",
    "variant",
    "elapsed_ms",
    "exit_code",
    "signal",
    "stdout_bytes",
    "stdout_sha256",
    "stderr_bytes",
    "stderr_sha256",
    "exact_output_parity",
  ];
  return (
    [
      headers.join(","),
      ...samples.map((sample) =>
        [
          sample.iteration,
          sample.warmup,
          sample.variant,
          sample.elapsedMs.toFixed(3),
          sample.exitCode,
          sample.signal,
          sample.stdoutBytes,
          sample.stdoutSha256,
          sample.stderrBytes,
          sample.stderrSha256,
          sample.exactOutputParity,
        ]
          .map(csvCell)
          .join(","),
      ),
    ].join("\n") + "\n"
  );
}

function percentChange(before, after) {
  return ((after - before) / before) * 100;
}

function renderReport(results) {
  const baseline = results.summary.baselineOneShot;
  const fallback = results.summary.candidateFallback;
  const daemon = results.summary.candidateDaemon;
  const fallbackDelta = fallback.medianMs - baseline.medianMs;
  const daemonDelta = daemon.medianMs - baseline.medianMs;
  const format = (value) => value.toFixed(3);
  const percent = (value) => `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
  return [
    "# CLI check with persistent specd benchmark",
    "",
    `- Run started (IST): ${results.runStartedAtIst}`,
    `- Baseline source commit: ${results.source.baselineCommit}`,
    `- Candidate source commit: ${results.source.candidateCommit}`,
    `- Candidate source SHA-256: ${results.source.sha256}`,
    `- Fixture: 69-file CLI archive, SHA-256 ${results.fixture.archiveSha256}`,
    `- Runtime: Node ${results.runtime.node}, ${results.runtime.platform} ${results.runtime.arch}; ${results.runtime.cpu}`,
    `- Sampling: ${results.sampling.warmupRuns} warmups + ${results.sampling.measuredRuns} measured fresh-process runs per path; median and nearest-rank p95.`,
    "- Parity: every candidate fallback and daemon-present run matched baseline exit status, stdout bytes, and stderr bytes exactly.",
    "",
    "## Results",
    "",
    `- Baseline one-shot check: ${format(baseline.medianMs)} ms median, ${format(baseline.p95Ms)} ms p95.`,
    `- Candidate with no daemon (full one-shot fallback): ${format(fallback.medianMs)} ms median, ${format(fallback.p95Ms)} ms p95; fallback probe delta ${format(fallbackDelta)} ms (${percent(percentChange(baseline.medianMs, fallback.medianMs))}).`,
    `- Candidate with watched daemon: ${format(daemon.medianMs)} ms median, ${format(daemon.p95Ms)} ms p95; change from baseline ${format(daemonDelta)} ms (${percent(percentChange(baseline.medianMs, daemon.medianMs))}).`,
    "",
    "## Measurement limits",
    "",
    "- This measures one `workflow check --json` fresh-process invocation on one local 69-file fixture. It does not measure daemon startup or make claims for query, graph, status, refs, definition, writes, repairs, or imports/exports.",
    "- The fallback delta compares c05a108 one-shot code with the candidate's one-attempt local probe followed by the complete existing one-shot path. Daemon timing includes CLI startup, endpoint discovery, initialize, health, disk reconciliation on the check RPC, and output formatting; it excludes daemon startup/indexing.",
    "- Each daemon-backed check scans the source inventory and reads source contents; unchanged files are not reparsed. The 69-file fixture does not establish scan cost for larger repositories.",
    "- Measurements are local macOS process timings. Windows named-pipe behavior and other machines were not measured.",
    "",
    "## Reproduction",
    "",
    `Run \`nub run build\` then \`node benchmarks/cli/${outputBase}.mjs\` from the repository root. The runner builds c05a108 in a temporary directory, extracts the fixed fixture, starts a production watching daemon for daemon-present samples, verifies exact output parity, and writes JSON, CSV, and this report. Its source SHA-256 covers the implementation, parity tests, docs, and runner files listed in the JSON.`,
    "",
  ].join("\n");
}

async function main() {
  const runStartedAtIst = localIstTimestamp();
  const sourceCommit = gitRevision();
  const temp = await mkdtemp(join(tmpdir(), "workflow-specd-cli-bench-"));
  const fixtureRoot = join(temp, "fixture");
  const baselineRoot = join(temp, "baseline");
  await mkdir(fixtureRoot, { recursive: true });
  await mkdir(baselineRoot, { recursive: true });

  let daemon;
  try {
    execFileSync("tar", ["-xzf", fixtureArchive, "-C", fixtureRoot]);
    await buildBaseline(baselineRoot);

    const baselineCli = await realpath(
      join(baselineRoot, "dist/workflow-cli.js"),
    );
    const candidateCli = join(repositoryRoot, "dist/workflow-cli.js");
    const baseline = await invokeCli(baselineCli, fixtureRoot);
    assert.equal(baseline.signal, null);
    assert.equal(baseline.exitCode, 0, JSON.stringify(baseline));
    assert.notEqual(baseline.stdout, "", JSON.stringify(baseline));
    const sourceIdentity = await sourceFingerprint();
    const fixtureIdentity = await fileSha256(fixtureArchive);
    const samples = [];
    const allIterations = [
      ...Array.from({ length: warmupRuns }, (_, index) => ({
        iteration: index + 1,
        warmup: true,
      })),
      ...Array.from({ length: measuredRuns }, (_, index) => ({
        iteration: index + 1,
        warmup: false,
      })),
    ];

    daemon = await startDaemon(fixtureRoot);
    for (const { iteration, warmup } of allIterations) {
      const orderedVariants =
        iteration % 2 === 0
          ? ["baselineOneShot", "candidateDaemon"]
          : ["candidateDaemon", "baselineOneShot"];
      for (const variant of orderedVariants) {
        const result =
          variant === "baselineOneShot"
            ? await invokeCli(baselineCli, fixtureRoot)
            : await invokeCli(candidateCli, fixtureRoot);
        samples.push(
          sampleRecord(iteration, warmup, variant, result, baseline),
        );
      }

      await stopDaemon(daemon);
      daemon = undefined;
      const fallback = await invokeCli(candidateCli, fixtureRoot);
      samples.push(
        sampleRecord(
          iteration,
          warmup,
          "candidateFallback",
          fallback,
          baseline,
        ),
      );
      if (iteration !== allIterations.at(-1)?.iteration || warmup) {
        daemon = await startDaemon(fixtureRoot);
      }
    }

    const measured = samples.filter((sample) => !sample.warmup);
    const valuesFor = (variant) =>
      measured
        .filter((sample) => sample.variant === variant)
        .map((sample) => sample.elapsedMs);
    const fixtureFiles = execFileSync("tar", ["-tzf", fixtureArchive], {
      encoding: "utf8",
    })
      .split("\n")
      .filter((path) => path && !path.endsWith("/"));
    const results = {
      schemaVersion: 1,
      benchmark: "workflow-cli-specd-check",
      runStartedAtIst,
      source: {
        baselineCommit,
        candidateCommit: sourceCommit,
        sha256: sourceIdentity,
        files: candidateCodeFiles,
      },
      fixture: {
        archive: fixtureName,
        archiveSha256: fixtureIdentity,
        fileCount: fixtureFiles.length,
      },
      runtime: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpu: cpus()[0]?.model ?? "unknown",
      },
      sampling: {
        warmupRuns,
        measuredRuns,
        order:
          "baseline and daemon-present alternate order; fallback measured with daemon stopped",
        percentiles: "median and nearest-rank p95",
      },
      cli: {
        command: "check --root <fixture> --json",
        baselinePath: baselineCli,
        baselineSha256: await fileSha256(baselineCli),
        candidatePath: candidateCli,
        candidateSha256: await fileSha256(candidateCli),
        expectedExitCode: baseline.exitCode,
        stdoutBytes: Buffer.byteLength(baseline.stdout),
        stdoutSha256: digest(baseline.stdout),
        stderrBytes: Buffer.byteLength(baseline.stderr),
        stderrSha256: digest(baseline.stderr),
      },
      summary: {
        baselineOneShot: summarize(valuesFor("baselineOneShot")),
        candidateFallback: summarize(valuesFor("candidateFallback")),
        candidateDaemon: summarize(valuesFor("candidateDaemon")),
      },
      parity: {
        checkedSamples: measured.length - measuredRuns,
        exactExitStdoutStderr: measured.every(
          (sample) => sample.exactOutputParity,
        ),
      },
      samples,
    };
    assert.equal(results.fixture.fileCount, 69);
    assert.equal(results.parity.exactExitStdoutStderr, true);
    assert.equal(results.parity.checkedSamples, measuredRuns * 2);

    const jsonPath = join(benchmarkDirectory, `${outputBase}.json`);
    const csvPath = join(benchmarkDirectory, `${outputBase}.csv`);
    const reportPath = join(benchmarkDirectory, `${outputBase}.md`);
    await Promise.all([
      writeFile(jsonPath, `${JSON.stringify(results, null, 2)}\n`, "utf8"),
      writeFile(csvPath, renderCsv(samples), "utf8"),
      writeFile(reportPath, renderReport(results), "utf8"),
    ]);
    process.stdout.write(
      `${JSON.stringify({ jsonPath, csvPath, reportPath, summary: results.summary }, null, 2)}\n`,
    );
  } finally {
    if (daemon) await stopDaemon(daemon);
    await rm(temp, { recursive: true, force: true });
  }
}

await main();
