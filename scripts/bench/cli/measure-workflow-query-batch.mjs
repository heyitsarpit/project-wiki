#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repositoryRoot = resolve(dirname(scriptPath), "../../..");

function usage() {
  return [
    "Usage:",
    "  node scripts/bench/cli/measure-workflow-query-batch.mjs",
    "    --root <generated-repository> --output <json-file>",
    "    [--cli <workflow-cli-entry>] [--queries <n>] [--repetitions <n>]",
    "",
    "Compares N separate read-only query.show protocol invocations with one",
    "typed query.batch request against the same generated repository.",
  ].join("\n");
}

function parseArgs(args) {
  const options = {
    root: undefined,
    output: undefined,
    cli: resolve(repositoryRoot, "dist/workflow-cli.js"),
    queries: 20,
    repetitions: 3,
  };
  const values = new Map([
    ["--root", "root"],
    ["--output", "output"],
    ["--cli", "cli"],
    ["--queries", "queries"],
    ["--repetitions", "repetitions"],
  ]);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
      continue;
    }
    const key = values.get(arg);
    if (!key) throw new Error(`Unknown argument: ${arg}`);
    const value = args[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error(`${arg} requires a value.`);
    options[key] = value;
    index += 1;
  }
  if (options.help) return options;
  if (!options.root) throw new Error("--root is required.");
  if (!options.output) throw new Error("--output is required.");
  options.root = resolve(options.root);
  options.output = resolve(options.output);
  options.cli = resolve(options.cli);
  options.queries = positiveInteger(options.queries, "--queries");
  options.repetitions = positiveInteger(options.repetitions, "--repetitions");
  return options;
}

function positiveInteger(value, name) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new Error(`${name} must be an integer from 1 through 100.`);
  }
  return parsed;
}

function compareCodePoint(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function queryRequests(root, count) {
  const tasksRoot = join(root, "workflow/tasks");
  const epics = (await readdir(tasksRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort(compareCodePoint);
  const requests = [];
  for (const epicId of epics) {
    const directory = join(tasksRoot, epicId);
    const files = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".task"))
      .map((entry) => entry.name)
      .filter((name) => basename(name) !== "epic.task")
      .sort(compareCodePoint);
    for (const file of files) {
      const source = await readFile(join(directory, file), "utf8");
      for (const line of source.split("\n")) {
        const task = /^ {4}(T\d+(?:[A-Za-z]\d*)*)$/.exec(line.trimEnd());
        if (!task) continue;
        const index = requests.length;
        requests.push({
          version: 1,
          op: "query.show",
          root,
          requestId: `query-${String(index + 1).padStart(2, "0")}`,
          input: { reference: `@task.${epicId}.${task[1]}` },
        });
        if (requests.length === count) return requests;
      }
    }
  }
  throw new Error(`Fixture contains fewer than ${count} task records.`);
}

function runProtocol(cli, root, request) {
  const child = spawnSync(process.execPath, [cli, "--json"], {
    cwd: root,
    encoding: "utf8",
    input: JSON.stringify(request),
    maxBuffer: 128 * 1024 * 1024,
  });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    throw new Error(
      `CLI exited ${child.status}: ${child.stderr || child.stdout}`,
    );
  }
  return {
    response: JSON.parse(child.stdout),
    stdoutBytes: Buffer.byteLength(child.stdout),
  };
}

function sourceRevision() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Could not read source revision: ${result.stderr}`);
  }
  return result.stdout.trim();
}

async function allFixturePaths(root) {
  const paths = [];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile()) {
        paths.push(absolute.slice(root.length + 1));
      }
    }
  }
  await visit(root);
  return paths.sort(compareCodePoint);
}

async function hashPaths(root, paths) {
  const hash = createHash("sha256");
  for (const path of paths) {
    hash.update(path);
    hash.update("\0");
    hash.update(await readFile(join(root, path)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function fixtureHashes(root) {
  const allPaths = await allFixturePaths(root);
  if (!allPaths.includes("workflow/spec.index")) {
    throw new Error("Fixture is missing workflow/spec.index.");
  }
  const queryArtifactPaths = [
    "workflow/spec.index",
    ...allPaths.filter(
      (path) =>
        /^(?:workflow|specs)\//.test(path) &&
        /\.(?:plan|task|spec)$/.test(path),
    ),
  ].sort(compareCodePoint);
  const fullFixturePaths = allPaths;
  return {
    queryArtifacts: {
      sha256: await hashPaths(root, queryArtifactPaths),
      files: queryArtifactPaths.length,
      scope:
        "workflow/spec.index plus .plan, .task, and .spec files under workflow/ and specs/; excludes .workflow-benchmark/manifest.json and .workflow-benchmark/generated-by.txt",
    },
    fullFixture: {
      sha256: await hashPaths(root, fullFixturePaths),
      files: fullFixturePaths.length,
      scope: "all regular files under the generated fixture root",
    },
  };
}

async function fileSha256(path) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

function median(values) {
  if (values.length === 0)
    throw new Error("Cannot compute median of no samples.");
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const requests = await queryRequests(options.root, options.queries);
  const batchRequest = {
    version: 1,
    op: "query.batch",
    root: options.root,
    requestId: "query-batch-benchmark",
    input: {
      queries: requests.map(
        ({ version: _version, root: _root, ...query }) => query,
      ),
    },
  };

  const warmupStandaloneResponses = requests.map((request) =>
    runProtocol(options.cli, options.root, request),
  );
  const warmupBatchResponse = runProtocol(
    options.cli,
    options.root,
    batchRequest,
  );
  assert.equal(warmupBatchResponse.response.ok, true);
  assert.deepEqual(
    warmupBatchResponse.response.data.results,
    warmupStandaloneResponses.map(({ response }) => response),
  );

  const standaloneMs = [];
  const batchMs = [];
  const standaloneStdoutBytes = [];
  const batchStdoutBytes = [];
  for (let repetition = 0; repetition < options.repetitions; repetition += 1) {
    let standaloneResponses;
    let batchResponse;
    if (repetition % 2 === 0) {
      let started = performance.now();
      standaloneResponses = requests.map((request) =>
        runProtocol(options.cli, options.root, request),
      );
      standaloneMs.push(performance.now() - started);
      standaloneStdoutBytes.push(
        standaloneResponses.reduce((sum, item) => sum + item.stdoutBytes, 0),
      );

      started = performance.now();
      batchResponse = runProtocol(options.cli, options.root, batchRequest);
      batchMs.push(performance.now() - started);
      batchStdoutBytes.push(batchResponse.stdoutBytes);
    } else {
      let started = performance.now();
      batchResponse = runProtocol(options.cli, options.root, batchRequest);
      batchMs.push(performance.now() - started);
      batchStdoutBytes.push(batchResponse.stdoutBytes);

      started = performance.now();
      standaloneResponses = requests.map((request) =>
        runProtocol(options.cli, options.root, request),
      );
      standaloneMs.push(performance.now() - started);
      standaloneStdoutBytes.push(
        standaloneResponses.reduce((sum, item) => sum + item.stdoutBytes, 0),
      );
    }

    assert.equal(batchResponse.response.op, "query.batch");
    assert.equal(batchResponse.response.ok, true);
    assert.deepEqual(
      batchResponse.response.data.results,
      standaloneResponses.map(({ response }) => response),
    );
  }

  const standaloneMedianMs = median(standaloneMs);
  const batchMedianMs = median(batchMs);
  const fixture = await fixtureHashes(options.root);
  const result = {
    schemaVersion: 1,
    label: "query-batch",
    fixture: {
      root: options.root,
      ...fixture,
      queries: requests.length,
    },
    sourceRevision: sourceRevision(),
    runtime: {
      node: process.version,
      platform: process.platform,
      architecture: process.arch,
    },
    cli: {
      path: options.cli,
      sha256: await fileSha256(options.cli),
    },
    parameters: {
      repetitions: options.repetitions,
      warmups: {
        standaloneInvocationsPerQuery: 1,
        batchInvocations: 1,
      },
      queryType: "query.show",
      timing: "wall clock around all child processes for each workload sample",
    },
    standalone: {
      invocationsPerSample: requests.length,
      samplesMs: standaloneMs.map((value) => Number(value.toFixed(3))),
      medianTotalMs: Number(standaloneMedianMs.toFixed(3)),
      medianPerQueryMs: Number(
        (standaloneMedianMs / requests.length).toFixed(3),
      ),
      stdoutBytes: standaloneStdoutBytes,
    },
    batch: {
      invocationsPerSample: 1,
      samplesMs: batchMs.map((value) => Number(value.toFixed(3))),
      medianTotalMs: Number(batchMedianMs.toFixed(3)),
      medianPerQueryMs: Number((batchMedianMs / requests.length).toFixed(3)),
      stdoutBytes: batchStdoutBytes,
    },
    speedup: Number((standaloneMedianMs / batchMedianMs).toFixed(2)),
    parity:
      "every batched result deep-equals its corresponding standalone response",
    queries: requests.map(({ requestId, input }) => ({
      requestId,
      reference: input.reference,
    })),
  };
  await writeFile(options.output, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.stack : String(error)}\n`,
  );
  process.exitCode = 1;
});
