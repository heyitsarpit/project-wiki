#!/usr/bin/env node
// Adapts the repo's workflow-specd-cli-check runner's process/readiness/parity
// instrumentation to the existing measure-workflow-cli list/show/next routes.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import { cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const parentRoot =
  process.env.SPEC_QUERY_PARENT ??
  "/private/tmp/spec-performance-daemon-query-parent";
const fixture =
  process.env.SPEC_QUERY_FIXTURE ??
  "/private/tmp/workflow-cli-cumulative-fixture-20260930";
const work =
  process.env.SPEC_QUERY_WORK ?? "/private/tmp/spec-daemon-query-measurement";
const output = join(root, "benchmarks/cli/daemon-query-2026-09-30");
const sampleCount = 18;
const names = ["parentOneShot", "candidateFallback", "candidateDaemon"];
const orders = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
].map((order) => order.map((index) => names[index]));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const git = (directory, ...args) =>
  execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim();
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return (
    (sorted[Math.floor((sorted.length - 1) / 2)] +
      sorted[Math.floor(sorted.length / 2)]) /
    2
  );
};
const summary = (values) => ({
  samples: values.length,
  p50Ms: median(values),
  p95Ms: [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1],
});
const json = (path, value) =>
  writeFile(
    path,
    execFileSync("nub", ["exec", "vp", "fmt", `--stdin-filepath=${path}`], {
      cwd: root,
      input: JSON.stringify(value, null, 2) + "\n",
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
    }),
  );
const normalize = (text, directory) => text.replaceAll(directory, "<ROOT>");

async function inventory(directory) {
  const files = [];
  async function visit(path, prefix = "") {
    const entries = (await readdir(path, { withFileTypes: true })).sort(
      (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(join(path, entry.name), relative);
      else {
        assert.ok(entry.isFile());
        const bytes = await readFile(join(path, entry.name));
        files.push({
          path: relative,
          bytes: bytes.length,
          sha256: hash(bytes),
        });
      }
    }
  }
  await visit(directory);
  return files;
}

async function treeHashes(directory, prefix) {
  return inventory(join(directory, prefix));
}

function capture(entry, args, cwd, input, extraArgs = []) {
  const started = performance.now();
  const child = spawn(process.execPath, [...extraArgs, entry, ...args], {
    cwd,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  if (input !== undefined) child.stdin.end(input);
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (bytes) => {
    stdout += bytes;
  });
  child.stderr.on("data", (bytes) => {
    stderr += bytes;
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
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

async function startDaemon(directory) {
  const child = spawn(
    process.execPath,
    [join(root, "dist/specd-main.js"), directory],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const lines = createInterface({ input: child.stdout });
  let stderr = "";
  child.stderr.on("data", (bytes) => {
    stderr += bytes;
  });
  const ready = await new Promise((resolvePromise, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Daemon readiness timeout: ${stderr}`)),
      15_000,
    );
    lines.once("line", (line) => {
      clearTimeout(timer);
      try {
        const value = JSON.parse(line);
        assert.equal(value.ready, true);
        resolvePromise(value);
      } catch (error) {
        reject(error);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Daemon exited ${code}: ${stderr}`));
    });
  });
  return {
    child,
    lines,
    ready,
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGTERM");
      await new Promise((resolvePromise, reject) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Daemon shutdown timeout"));
        }, 5000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolvePromise();
        });
      });
      lines.close();
    },
  };
}

const sourcePaths = [
  "src/workflow-workspace.ts",
  "src/workflow-query-service.ts",
  "src/workflow-application.ts",
  "src/specd-server.ts",
  "src/specd-client.ts",
  "src/specd-workflow-application.ts",
  "src/test/workflow-workspace.test.ts",
  "src/test/specd-rpc-transport.test.ts",
  "src/test/workflow-cli-daemon.test.ts",
  "docs/specd-rpc.md",
  "vite.config.ts",
  "nub.lock",
];

async function main() {
  await mkdir(join(output, "raw"), { recursive: true });
  await mkdir(join(output, "profiles"), { recursive: true });
  await mkdir(work, { recursive: true });
  const initialInventory = await inventory(fixture);
  assert.equal(initialInventory.length, 69);
  const variants = {};
  const checker = {};
  for (const name of names) {
    const directory = join(work, name);
    await cp(fixture, directory, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    const sourceRoot = name === "parentOneShot" ? parentRoot : root;
    variants[name] = {
      root: await realpath(directory),
      sourceRoot,
      sourceRevision: git(sourceRoot, "rev-parse", "HEAD"),
      cli: join(sourceRoot, "dist/workflow-cli/workflow-cli-bootstrap.mjs"),
      sourceHashes: Object.fromEntries(
        await Promise.all(
          sourcePaths.map(async (path) => [
            path,
            hash(await readFile(join(sourceRoot, path))),
          ]),
        ),
      ),
      packedHashes: await treeHashes(sourceRoot, "dist/workflow-cli"),
      libraryHashes: await treeHashes(sourceRoot, "dist"),
    };
    checker[name] = (
      await import(
        pathToFileURL(join(sourceRoot, "dist/repository-check.js")).href
      )
    ).checkRepository;
    assert.deepEqual(await inventory(directory), initialInventory);
    assert.deepEqual(await checker[name](directory), {
      ok: true,
      diagnostics: [],
    });
  }
  const daemon = await startDaemon(variants.candidateDaemon.root);
  const manifest = JSON.parse(
    await readFile(join(fixture, ".workflow-benchmark/manifest.json"), "utf8"),
  );
  const target = manifest.targets.task;
  const reference = `@task.${target.path.split("/")[2]}.${target.id}`;
  const operations = [
    {
      id: "query-list-task",
      args: ["list", "task"],
      op: "query.list",
      input: { kind: "task" },
    },
    {
      id: "query-show-task",
      args: ["show", reference],
      op: "query.show",
      input: { reference },
    },
    { id: "query-next", args: ["next"], op: "query.next", input: {} },
  ];
  const routes = operations.flatMap((operation) =>
    ["json", "text", "stdin"].map((mode) => ({
      ...operation,
      id: `${operation.id}-${mode}`,
      mode,
    })),
  );
  const metadata = {
    startedAtUtc: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpu: cpus()[0].model,
    applicationParent: "889d0f22f3cb2ac79a28fb59ab95c045a97b5196",
    candidateCapturedBeforeCommit: true,
    runnerSha256: hash(await readFile(fileURLToPath(import.meta.url))),
    fixtureInventory: initialInventory,
    fixtureInventorySha256: hash(JSON.stringify(initialInventory)),
    fixtureArchiveSha256: hash(
      await readFile(
        join(
          root,
          "benchmarks/cli/fixtures/workflow-cli-bun-packaging-fixture-2026-09-29.tar.gz",
        ),
      ),
    ),
    variants,
    daemonReady: daemon.ready,
    sampleCount,
    warmupsPerVariantPerRoute: 2,
    orders,
    routes,
    gate: {
      exactOutputExitFileCheckParity: true,
      daemonP95NoRegressionAgainstBothOneShotVariants: true,
      pairedGain:
        "median parent/daemon and fallback/daemon >=1.05; each 9-pair half >=1.05; >=15/18 faster pairs against both one-shot variants",
      noCrossRouteAggregate: true,
    },
  };
  await json(join(output, "metadata.json"), metadata);
  const all = [];
  const summaries = [];
  try {
    for (const route of routes) {
      const pairs = [];
      for (let iteration = -2; iteration < sampleCount; iteration++) {
        const warmup = iteration < 0;
        const order = warmup ? names : orders[iteration % orders.length];
        const records = [];
        for (const [position, name] of order.entries()) {
          const variant = variants[name];
          const args =
            route.mode === "stdin"
              ? ["--json"]
              : [
                  "query",
                  ...route.args,
                  ...(route.mode === "json" ? ["--json"] : []),
                  "--root",
                  variant.root,
                ];
          const input =
            route.mode === "stdin"
              ? JSON.stringify({
                  version: 1,
                  op: route.op,
                  root: variant.root,
                  requestId: route.id,
                  input: route.input,
                })
              : undefined;
          const result = await capture(variant.cli, args, variant.root, input);
          assert.equal(result.exitCode, 0);
          assert.equal(result.signal, null);
          const after = await inventory(variant.root);
          assert.deepEqual(after, initialInventory);
          const check = await checker[name](variant.root);
          assert.deepEqual(check, { ok: true, diagnostics: [] });
          const record = {
            route: route.id,
            variant: name,
            iteration: warmup ? iteration + 3 : iteration + 1,
            warmup,
            position: position + 1,
            args,
            input,
            ...result,
            normalizedStdoutSha256: hash(
              normalize(result.stdout, variant.root),
            ),
            normalizedStderrSha256: hash(
              normalize(result.stderr, variant.root),
            ),
            afterInventory: after,
            check,
          };
          const filename = `${route.id}-${warmup ? "warm" : "pair"}${record.iteration}-${name}.json`;
          await json(join(output, "raw", filename), record);
          records.push({ ...record, raw: `raw/${filename}` });
          all.push({
            ...record,
            stdout: undefined,
            stderr: undefined,
            afterInventory: undefined,
            raw: `raw/${filename}`,
          });
        }
        for (const record of records.slice(1)) {
          assert.equal(
            record.normalizedStdoutSha256,
            records[0].normalizedStdoutSha256,
          );
          assert.equal(
            record.normalizedStderrSha256,
            records[0].normalizedStderrSha256,
          );
        }
        if (!warmup) pairs.push(records);
        await json(join(output, "partial.json"), { metadata, all, summaries });
      }
      const forName = (name) =>
        pairs.map((records) =>
          records.find((record) => record.variant === name),
        );
      const stats = Object.fromEntries(
        names.map((name) => [
          name,
          summary(forName(name).map((record) => record.elapsedMs)),
        ]),
      );
      const positions = Object.fromEntries(
        names.map((name) => [
          name,
          [1, 2, 3].map(
            (position) =>
              forName(name).filter((record) => record.position === position)
                .length,
          ),
        ]),
      );
      for (const counts of Object.values(positions))
        assert.deepEqual(counts, [6, 6, 6]);
      const comparedTo = Object.fromEntries(
        names.slice(0, 2).map((name) => {
          const ratios = forName(name).map(
            (record, index) =>
              record.elapsedMs / forName("candidateDaemon")[index].elapsedMs,
          );
          return [
            name,
            {
              pairedMedianRatio: median(ratios),
              firstHalfPairedMedianRatio: median(ratios.slice(0, 9)),
              secondHalfPairedMedianRatio: median(ratios.slice(9)),
              daemonFasterPairs: ratios.filter((ratio) => ratio > 1).length,
              p95Pass: stats.candidateDaemon.p95Ms <= stats[name].p95Ms,
              gainPass:
                median(ratios) >= 1.05 &&
                median(ratios.slice(0, 9)) >= 1.05 &&
                median(ratios.slice(9)) >= 1.05 &&
                ratios.filter((ratio) => ratio > 1).length >= 15,
            },
          ];
        }),
      );
      const routeSummary = {
        route: route.id,
        stats,
        positions,
        comparedTo,
        exactParity: true,
        gatePass: Object.values(comparedTo).every(
          (value) => value.p95Pass && value.gainPass,
        ),
      };
      summaries.push(routeSummary);
      process.stdout.write(JSON.stringify(routeSummary) + "\n");
    }
    // Directional profiles occur after unprofiled matched sampling and are excluded.
    for (const name of ["parentOneShot", "candidateDaemon"]) {
      const variant = variants[name];
      const result = await capture(
        variant.cli,
        ["query", "list", "task", "--json", "--root", variant.root],
        variant.root,
        undefined,
        [
          "--cpu-prof",
          `--cpu-prof-dir=${join(output, "profiles")}`,
          `--cpu-prof-name=${name}.cpuprofile`,
        ],
      );
      await json(join(output, "profiles", `${name}.json`), result);
    }
    const results = {
      metadata,
      finishedAtUtc: new Date().toISOString(),
      summaries,
      samples: all,
    };
    await json(join(output, "results.json"), results);
    const columns = [
      "route",
      "variant",
      "iteration",
      "warmup",
      "position",
      "elapsedMs",
      "exitCode",
      "normalizedStdoutSha256",
      "normalizedStderrSha256",
      "raw",
    ];
    await writeFile(
      join(output, "samples.csv"),
      [
        columns.join(","),
        ...all.map((record) => columns.map((key) => record[key]).join(",")),
      ].join("\n") + "\n",
    );
  } finally {
    await daemon.stop();
  }
}
await main();
