#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const out = path.join(root, "benchmarks/cli/cumulative-2026-09-30");
const jsonPath = path.join(out, "workflow-cli-cumulative-2026-09-30.json");
const csvPath = path.join(out, "workflow-cli-cumulative-2026-09-30.csv");
const reportPath = path.join(out, "workflow-cli-cumulative-2026-09-30-summary.md");
const data = JSON.parse(await readFile(jsonPath, "utf8"));
const rawRoot = path.join(out, "raw-runs");
const identityFields = [
  "elapsedMs", "setupMs", "exitCode", "signal", "error", "inputBytes",
  "inputSha256", "protocolRequestSha256", "stdoutBytes", "stderrBytes",
  "stdoutSha256", "stderrSha256", "stdoutNormalizedSha256",
  "stderrNormalizedSha256", "args",
];
const csvCell = (value) => {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};
const runByKey = new Map(data.runs.map((run) => [`${run.type}:${run.pair ?? run.warmupIndex}:${run.variant}`, run]));
let linkedMeasuredRuns = 0;
for (const run of data.runs) {
  if (run.type !== "measured") {
    run.rawInvocationJson = null;
    run.rawArtifactsNote = "Original warmup invocation file was overwritten by the excluded duplicate warmup; sample values are retained in this aggregate.";
    delete run.json;
    continue;
  }
  const relative = `raw-runs/workflow-cli-${run.label}.json`;
  const raw = JSON.parse(await readFile(path.join(out, relative), "utf8"));
  assert.equal(raw.status, "complete", `${run.label} did not complete`);
  assert.equal(raw.label, run.label, `${relative} label mismatch`);
  assert.equal(raw.cli.sha256, data.metadata.revisions[run.variant].cliSha256, `${run.label} bundle mismatch`);
  assert.equal(raw.cases.length, data.routes.length, `${run.label} route count mismatch`);
  for (const rawCase of raw.cases) {
    const route = data.routes.find((candidate) => candidate.id === rawCase.id);
    assert.ok(route, `${run.label} contains unknown route ${rawCase.id}`);
    assert.equal(rawCase.samples.length, 1, `${run.label}/${rawCase.id} has non-single invocation sample`);
    const pairSample = route.samples.find((sample) => sample.type === "measured" && sample.pair === run.pair && sample.variant === run.variant);
    assert.ok(pairSample, `missing aggregate sample ${route.id}/${run.pair}/${run.variant}`);
    for (const field of identityFields) {
      assert.deepEqual(rawCase.samples[0][field], pairSample.sample[field], `${run.label}/${route.id}/${field} mismatch`);
    }
    pairSample.revisionCommit = data.metadata.revisions[run.variant].commit;
    pairSample.cliBundleSha256 = data.metadata.revisions[run.variant].cliSha256;
    pairSample.rawInvocationJson = relative;
  }
  run.rawInvocationJson = relative;
  delete run.rawArtifactsNote;
  delete run.json;
  linkedMeasuredRuns++;
}
assert.equal(linkedMeasuredRuns, 40);
for (const route of data.routes) {
  const measured = route.samples.filter((sample) => sample.type === "measured");
  assert.equal(measured.length, 40);
  assert.ok(measured.every((sample) => sample.revisionCommit && sample.cliBundleSha256 && sample.rawInvocationJson));
}
data.metadata.rawRunArchive = {
  matchedMeasuredInvocationJsonFiles: linkedMeasuredRuns,
  totalMeasuredInvocationJsonFiles: 40,
  linkage: "Exact runner label, route ID, variant/revision bundle SHA-256, pair, elapsed/setup values, exits, args, byte counts, and raw/normalized stdout/stderr hashes were cross-checked against every aggregate sample.",
  warmupInvocationFiles: "Original warmup files were overwritten by excluded duplicate warmups; original warmup sample values remain in the aggregate JSON/CSV.",
};
data.excludedAttempts.interruptedInvocation.reason = "The accidental duplicate pair-1 baseline invocation was interrupted before a complete runner result was appended. It is excluded; the original included pair-1 baseline result remains linked by its exact runner label.";
data.metadata.excludedAttempts.interruptedDuplicateInvocation.reason = data.excludedAttempts.interruptedInvocation.reason;

const csvRows = [[
  "route_id", "route_name", "family", "invocation", "phase", "pair",
  "execution_order", "variant", "revision_commit", "cli_bundle_sha256",
  "elapsed_ms", "setup_ms", "exit_code", "expected_exit_code", "stdout_bytes",
  "stderr_bytes", "stdout_sha256", "stderr_sha256", "stdout_normalized_sha256",
  "stderr_normalized_sha256", "input_sha256", "raw_run_json",
]];
for (const route of data.routes) {
  for (const item of route.samples) {
    const run = runByKey.get(`${item.type}:${item.pair ?? item.warmupIndex}:${item.variant}`);
    csvRows.push([
      route.id, route.name, route.family, route.invocation, item.type, item.pair ?? "",
      item.order, item.variant, item.revisionCommit, item.cliBundleSha256,
      item.sample.elapsedMs, item.sample.setupMs, item.sample.exitCode,
      item.expectedExitCode, item.sample.stdoutBytes, item.sample.stderrBytes,
      item.sample.stdoutSha256, item.sample.stderrSha256,
      item.sample.stdoutNormalizedSha256, item.sample.stderrNormalizedSha256,
      item.sample.inputSha256, item.rawInvocationJson ?? run?.rawInvocationJson,
    ]);
  }
}
await writeFile(jsonPath, `${JSON.stringify(data, null, 2)}\n`);
await writeFile(csvPath, `${csvRows.map((row) => row.map(csvCell).join(",")).join("\n")}\n`);
let report = await readFile(reportPath, "utf8");
report = report.replace(
  "## Raw artifacts\n",
  "Measured invocation JSONs are linked by exact runner label and cross-checked against all 11 route IDs, baseline/current bundle hashes, pair numbers, elapsed/setup values, exits, args, byte counts, and raw/normalized stdout/stderr hashes. The first four warmup invocation files were overwritten by the excluded duplicate warmups; their values are retained in the canonical aggregate.\n\n## Raw artifacts\n",
);
await writeFile(reportPath, report);
console.log(`Linked and verified ${linkedMeasuredRuns} pair-labeled measured invocation files across ${data.routes.length} routes.`);
