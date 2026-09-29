#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const [beforePath, afterPath, outputPath] = process.argv.slice(2);
if (!beforePath || !afterPath || !outputPath) {
  throw new Error(
    "Usage: node export-workflow-formatter-samples.mjs BEFORE.json AFTER.json OUTPUT.csv",
  );
}

const readJson = async (path) =>
  JSON.parse(await readFile(resolve(path), "utf8"));
const before = await readJson(beforePath);
const after = await readJson(afterPath);

assert.deepEqual(before.fixture, after.fixture, "fixture identity changed");
assert.deepEqual(
  before.routes.map(({ id }) => id),
  after.routes.map(({ id }) => id),
  "route inventory changed",
);

const csv = (value) => {
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
const rows = [
  [
    "label",
    "captured_at_utc",
    "head_revision",
    "source_diff_sha256",
    "fixture_sha256",
    "route",
    "sample_index",
    "elapsed_ms",
    "exit_code",
    "stdout_bytes",
    "stderr_bytes",
    "stdout_sha256",
    "stderr_sha256",
  ],
];

for (const dataset of [before, after]) {
  for (const route of dataset.routes) {
    assert.equal(route.samplesMs.length, route.statistics.n);
    assert.equal(route.output.exitCode, route.expectedExitCode);
    for (const [index, elapsedMs] of route.samplesMs.entries()) {
      rows.push([
        dataset.label,
        dataset.capturedAt,
        dataset.revision,
        dataset.codeState?.unstagedDiffSha256 ?? "",
        dataset.fixture.sha256,
        route.id,
        index + 1,
        elapsedMs,
        route.output.exitCode,
        route.output.stdoutBytes,
        route.output.stderrBytes,
        route.output.stdoutSha256,
        route.output.stderrSha256,
      ]);
    }
  }
}

await writeFile(
  resolve(outputPath),
  `${rows.map((row) => row.map(csv).join(",")).join("\n")}\n`,
);
process.stdout.write(
  `${JSON.stringify(
    {
      outputPath: resolve(outputPath),
      rows: rows.length - 1,
      routes: before.routes.length,
      samplesPerRoute: before.routes[0]?.samplesMs.length,
      fixtureSha256: before.fixture.sha256,
    },
    null,
    2,
  )}\n`,
);
