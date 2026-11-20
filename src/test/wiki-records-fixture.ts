import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type test from "node:test";
import { fileURLToPath } from "node:url";

import { createWorkflowApplicationService } from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";

/** Shared fixture for the wiki-records tests. Everything goes through the CLI. */

const service = createWorkflowApplicationService();

/** The fixed clock every CLI call runs on; "today" in every case is this date (UTC). */
export const TODAY = "2026-11-22";
const NOW = new Date(`${TODAY}T10:00:00Z`);

export interface CliResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs the CLI in process and captures what it prints. */
export async function cli(args: readonly string[]): Promise<CliResult> {
  let stdout = "";
  let stderr = "";
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  }) as typeof process.stderr.write;
  try {
    const status = await runWorkflowCli(args, {
      applicationService: service,
      now: () => NOW,
    });
    return { status, stdout, stderr };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

/** Runs the real CLI entry point in a child process, with standard input. */
export function cliProcess(
  cwd: string,
  args: readonly string[],
  input?: string,
): CliResult {
  const entry = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));
  const result = spawnSync(process.execPath, [entry, ...args], {
    cwd,
    encoding: "utf8",
    ...(input === undefined ? {} : { input }),
    env: { ...process.env, XDG_STATE_HOME: join(cwd, "state") },
  });
  return {
    status: result.status ?? -1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

/** Both output streams, for a substring or pattern check. */
export function allOutput(result: CliResult): string {
  return `${result.stdout}\n${result.stderr}`;
}

/** Parses a `--json` result, failing with the raw output when it is not JSON. */
export function json(result: CliResult): Record<string, unknown> {
  try {
    return JSON.parse(result.stdout) as Record<string, unknown>;
  } catch {
    throw new Error(
      `not JSON (exit ${result.status}): ${result.stdout}${result.stderr}`,
    );
  }
}

/** A payload of a `--json` result that must be present, with the exit code checked. */
function payload(result: CliResult, key: string): unknown {
  assert.equal(result.status, 0, allOutput(result));
  const data = json(result);
  assert.ok(key in data, `no "${key}" in ${result.stdout}`);
  return data[key];
}

export type Json = Record<string, unknown>;

/** `wk show @kind.name --json`: the `record` payload. */
export async function record(root: string, ref: string): Promise<Json> {
  return payload(await cli(["show", ref, "--json", "--root", root]), "record") as Json;
}

/** `wk show @kind.name#slug --json`: the `item` payload. */
export async function item(root: string, ref: string): Promise<Json> {
  return payload(await cli(["show", ref, "--json", "--root", root]), "item") as Json;
}

/** `wk list KIND ... --json`: the `records` payload. */
export async function records(root: string, ...args: string[]): Promise<Json[]> {
  return payload(
    await cli(["list", ...args, "--json", "--root", root]),
    "records",
  ) as Json[];
}

/** `wk list defer|question ... --json`: the `items` payload. */
export async function listItems(root: string, ...args: string[]): Promise<Json[]> {
  return payload(
    await cli(["list", ...args, "--json", "--root", root]),
    "items",
  ) as Json[];
}

/** An item without its `text`, which must be a string: the rest is compared exactly. */
export function bare(entry: Json): Json {
  assert.equal(typeof entry["text"], "string", JSON.stringify(entry));
  const { text: _text, ...rest } = entry;
  return rest;
}

/** The `error.code` of a failed `--json` result. */
export function errorCode(result: CliResult): unknown {
  const error = json(result)["error"] as Json | undefined;
  return error?.["code"];
}

// Canonical: `wk format --check` passes on these files.
const base: Record<string, string> = {
  "wiki/config.json": "{}\n",
  "wiki/plans/Road.plan": [
    "plan Road",
    "title   Road",
    "goal",
    "    Ship the road.",
    "",
    "outcomes",
    "    O1  The road is open.",
    "",
  ].join("\n"),
  "wiki/tasks/Road/epic.task": [
    "epic         Road",
    "title        Road",
    "status       active",
    "",
  ].join("\n"),
  "wiki/tasks/Road/P1.task": [
    "phase P1",
    "title One",
    "tasks",
    "    T1",
    "        title    Build it",
    "        status   open",
    "        priority high",
    "",
  ].join("\n"),
};

/** The shared repository (Plan Road, Epic Road, Task T1) plus the given files. */
export async function repo(
  t: test.TestContext,
  files: Record<string, string> = {},
  options: { readonly git?: boolean; readonly subdir?: string } = {},
): Promise<string> {
  const top = await mkdtemp(join(tmpdir(), "wiki-records-"));
  t.after(async () => rm(top, { recursive: true, force: true }));
  const root = options.subdir === undefined ? top : join(top, options.subdir);
  await put(root, { ...base, ...files });
  if (options.git === true) initGit(top);
  return root;
}

/** Writes files under a root, creating folders. */
export async function put(
  root: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents, "utf8");
  }
}

export async function read(root: string, path: string): Promise<string> {
  return readFile(join(root, path), "utf8");
}

export async function exists(root: string, path: string): Promise<boolean> {
  try {
    await readFile(join(root, path));
    return true;
  } catch {
    return false;
  }
}

/** Runs `wk check --json` and returns its exit code and diagnostic codes. */
export async function check(root: string, extra: readonly string[] = []) {
  const result = await cli(["check", ...extra, "--json", "--root", root]);
  let data: Record<string, unknown> = {};
  try {
    data = json(result);
  } catch {
    // a usage error prints plain text: report no diagnostics and the exit code
  }
  const diagnostics = (data["diagnostics"] ?? []) as {
    code: string;
    filePath?: string;
    message?: string;
    line?: number;
  }[];
  return {
    status: result.status,
    diagnostics,
    codes: diagnostics.map(({ code }) => code),
  };
}

/** Runs `wk lint --json` and returns its findings. */
export async function lint(root: string) {
  const result = await cli(["lint", "--json", "--root", root]);
  const data = json(result);
  const findings = (data["findings"] ?? []) as {
    code: string;
    file: string;
    line: number;
  }[];
  return { status: result.status, findings };
}

const gitEnv = (date: string) => ({
  ...process.env,
  GIT_AUTHOR_DATE: `${date}T12:00:00Z`,
  GIT_COMMITTER_DATE: `${date}T12:00:00Z`,
  GIT_CONFIG_NOSYSTEM: "1",
});

export function git(root: string, date: string, ...args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: gitEnv(date),
  });
}

export function initGit(root: string): void {
  git(root, "2026-11-01", "init", "-q");
  git(root, "2026-11-01", "config", "user.name", "Test");
  git(root, "2026-11-01", "config", "user.email", "test@example.com");
  git(root, "2026-11-01", "config", "commit.gpgsign", "false");
}

/** Commits everything with a fixed date; returns the full hash. */
export function commitAll(root: string, date: string, message: string): string {
  git(root, date, "add", "-A");
  git(root, date, "commit", "-q", "--allow-empty", "-m", message);
  return git(root, date, "rev-parse", "HEAD").trim();
}

/** The first 7 characters of a hash: every short-hash length starts with it. */
export function short(hash: string): string {
  return hash.slice(0, 7);
}

/** A proposal file with frontmatter. */
export function proposal(
  name: string,
  status: string | undefined,
  body: string,
  extra: readonly string[] = [],
): string {
  return [
    "---",
    `proposal ${name}`,
    ...(status === undefined ? [] : [`status ${status}`]),
    ...extra,
    "---",
    `# ${name} title`,
    "",
    body,
    "",
  ].join("\n");
}
