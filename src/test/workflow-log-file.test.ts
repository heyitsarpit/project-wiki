import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { checkRepository } from "../repository-check.js";
import {
  convertEpicLogTask,
  convertMarkdownLog,
  wrapLogText,
} from "../workflow-log-file.js";
import { createWorkflowApplicationService } from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";

const service = createWorkflowApplicationService();

async function cli(args: readonly string[]) {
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
      now: () => new Date("2026-11-15T13:00:00Z"),
    });
    return { status, stdout, stderr };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

const phase = [
  "phase P1",
  "title One",
  "tasks",
  "    T1",
  "        title     Build it",
  "        status    open",
  "        priority  high",
  "",
].join("\n");

const good = [
  "log E",
  "",
  "note 2026-11-15T10:21:13Z",
  "    Run started at `344aa819`; current Task @task.E.T1; no live agents.",
  "",
  "note 2026-11-15T12:55:45Z",
  '    Decision (user, 2026-11-15): "i\'m setting the limit to 100%".',
  "    The usage reserve is 100 percent weekly.",
  "",
].join("\n");

async function repository(
  t: test.TestContext,
  files: Record<string, string> = {},
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-log-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries({
    "wiki/tasks/E/epic.task": "epic E\ntitle E\nstatus active\n",
    "wiki/tasks/E/P1.task": phase,
    "wiki/tasks/E/E.log": good,
    ...files,
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  return root;
}

const codes = async (root: string) =>
  (await checkRepository(root)).diagnostics.map(({ code }) => code);

test("check accepts a well-formed .log", async (t) => {
  assert.deepEqual(await codes(await repository(t)), []);
});

test("check enforces the log rules", async (t) => {
  const cases: [string, string, string][] = [
    ["wrong header", good.replace("log E", "log F"), "LOG_NAME_MISMATCH"],
    [
      "decreasing time",
      good.replace("2026-11-15T12:55:45Z", "2026-11-15T09:00:00Z"),
      "LOG_NOTE_ORDER",
    ],
    [
      "not UTC",
      good.replace("2026-11-15T10:21:13Z", "2026-11-15T10:21:13+01:00"),
      "LOG_TIMESTAMP",
    ],
    [
      "four body lines",
      `${good}\nnote 2026-11-15T13:00:00Z\n    a\n    b\n    c\n    d\n`,
      "LOG_BODY_LINES",
    ],
    ["empty body", `${good}\nnote 2026-11-15T13:00:00Z\n`, "LOG_BODY_LINES"],
    [
      "long line",
      `${good}\nnote 2026-11-15T13:00:00Z\n    ${"x".repeat(117)}\n`,
      "LOG_LINE_LENGTH",
    ],
    ["stray field", `${good}\ntitle nope\n`, "LOG_FIELD"],
    [
      "dangling link",
      `${good}\nnote 2026-11-15T13:00:00Z\n    See @task.E.T9.\n`,
      "UNRESOLVED_PROSE_REFERENCE",
    ],
    [
      "dangling code link",
      `${good}\nnote 2026-11-15T13:00:00Z\n    See code:src/none.ts.\n`,
      "UNRESOLVED_CODE_LINK",
    ],
  ];
  for (const [name, source, code] of cases) {
    const root = await repository(t, { "wiki/tasks/E/E.log": source });
    assert.ok((await codes(root)).includes(code), `${name}: ${code}`);
  }
});

test("an Epic with notes in both log.task and E.log fails check", async (t) => {
  const root = await repository(t, {
    "wiki/tasks/E/log.task":
      "log E\nnote 2026-11-14T10:00:00Z\n    Old note.\n",
  });
  assert.ok((await codes(root)).includes("EPIC_NOTES_IN_BOTH"));
});

test("format keeps a .log byte for byte, and canonicalises a loose one", async (t) => {
  const root = await repository(t);
  assert.equal((await cli(["format", "--write", "--root", root])).status, 0);
  assert.equal(await readFile(join(root, "wiki/tasks/E/E.log"), "utf8"), good);
  const loose = good.replaceAll("\n\n", "\n").replace("    Run", "      Run");
  await writeFile(join(root, "wiki/tasks/E/E.log"), loose);
  await cli(["format", "--write", "--root", root]);
  assert.equal(await readFile(join(root, "wiki/tasks/E/E.log"), "utf8"), good);
});

test("status, brief, show --notes and edit read and write the .log", async (t) => {
  const root = await repository(t);
  await cli(["format", "--write", "--root", root]);
  const status = await cli(["status", "--root", root]);
  assert.match(status.stdout, /Decision \(user, 2026-11-15\)/);
  const brief = await cli(["brief", "@task.E.T1", "--root", root]);
  assert.match(
    brief.stdout,
    /2026-11-15T10:21:13Z wiki\/tasks\/E\/E\.log:3 Run started/,
  );
  const shown = await cli(["show", "@epic.E", "--notes", "1", "--root", root]);
  assert.match(shown.stdout, /2026-11-15T12:55:45Z/);
  const edited = await cli([
    "edit",
    "@epic.E",
    "--now",
    "--text",
    "note=Resumed with @task.E.T1 next.",
    "--root",
    root,
  ]);
  assert.equal(edited.status, 0, edited.stderr);
  const source = await readFile(join(root, "wiki/tasks/E/E.log"), "utf8");
  assert.equal(
    source,
    `${good}\nnote 2026-11-15T13:00:00Z\n    Resumed with @task.E.T1 next.\n`,
  );
  assert.equal(
    await cli(["format", "--check", "--root", root]).then((r) => r.status),
    0,
  );
});

test("wk log add writes a canonical entry and refuses one that does not fit", async (t) => {
  const root = await repository(t);
  const added = await cli([
    "log",
    "add",
    "E",
    "--text",
    "Plain note.",
    "--root",
    root,
  ]);
  assert.equal(added.status, 0, added.stderr);
  const source = await readFile(join(root, "wiki/tasks/E/E.log"), "utf8");
  assert.ok(source.endsWith("\nnote 2026-11-15T13:00:00Z\n    Plain note.\n"));
  const long = await cli([
    "log",
    "add",
    "E",
    "--text",
    "word ".repeat(100),
    "--root",
    root,
  ]);
  assert.equal(long.status, 1);
  assert.match(long.stderr, /3 lines/);
  assert.equal(
    await readFile(join(root, "wiki/tasks/E/E.log"), "utf8"),
    source,
  );
  const none = await cli(["log", "add", "Nope", "--text", "x", "--root", root]);
  assert.equal(none.status, 1);
});

test("wk log show prints the last notes, filters by link, and --json is JSONL", async (t) => {
  const root = await repository(t);
  const last = await cli(["log", "show", "E", "--last", "1", "--root", root]);
  assert.match(last.stdout, /2026-11-15T12:55:45Z/);
  assert.doesNotMatch(last.stdout, /344aa819/);
  const linked = await cli([
    "log",
    "show",
    "E",
    "--link",
    "@task.E.T1",
    "--json",
    "--root",
    root,
  ]);
  const rows = linked.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(rows, [
    {
      log: "E",
      timestamp: "2026-11-15T10:21:13Z",
      body: "Run started at `344aa819`; current Task @task.E.T1; no live agents.",
      links: ["@task.E.T1"],
    },
  ]);
  const all = await cli(["log", "show", "E", "--json", "--root", root]);
  assert.equal(all.stdout.trim().split("\n").length, 2);
});

test("wrapLogText fits 3 lines of 116 characters or reports that it cannot", () => {
  assert.deepEqual(wrapLogText("a b c"), ["a b c"]);
  const lines = wrapLogText("word ".repeat(40).trim());
  assert.ok(lines && lines.length === 2 && lines.every((l) => l.length <= 116));
  assert.equal(wrapLogText("word ".repeat(100).trim()), undefined);

  const tagLines = wrapLogText(
    `${"word ".repeat(20)}[deferred: user 2026-11-26] deferred for now. ${"word ".repeat(16)}Reopen if: a real app needs it.`,
  );
  assert.ok(tagLines && tagLines.every((line) => line.length <= 116));
  const joined = tagLines.join("\n");
  assert.ok(joined.includes("[deferred: user 2026-11-26]"), joined);
  assert.ok(joined.includes("Reopen if:"), joined);
});

test("an Epic's log.task converts to <EPIC>.log, reporting notes that do not fit", () => {
  const source = [
    "log E",
    "note 2026-11-15T10:00:00Z",
    "    Short note about @task.E.T1.",
    "note 2026-11-15T11:00:00Z",
    `    ${"word ".repeat(30).trim()}`,
    "",
    `    ${"word ".repeat(100).trim()}`,
    "",
  ].join("\n");
  const result = convertEpicLogTask(source, "E");
  assert.equal(
    result.content,
    "log E\n\nnote 2026-11-15T10:00:00Z\n    Short note about @task.E.T1.\n",
  );
  assert.equal(result.converted, 1);
  assert.deepEqual(
    result.failures.map(({ label }) => label),
    ["2026-11-15T11:00:00Z"],
  );
});

test("a markdown log converts to a .log, each dated section a note led by the Spec it changed", () => {
  const source = [
    "# Spec log",
    "",
    "Intro text.",
    "",
    "## WriteLanes R4 reworded to agree with R14 (2026-11-11)",
    "",
    "R4 said one thing; R14 said another. R4 now agrees.",
    "",
    "## Undated section",
    "",
    "Text.",
    "",
    "## Turn.spec R1 links its Plan items (2026-11-10)",
    "",
    "Items linked instead of copied.",
    "",
  ].join("\n");
  const result = convertMarkdownLog(source, "specs");
  assert.equal(result.converted, 2);
  assert.equal(
    result.content,
    [
      "log specs",
      "",
      "note 2026-11-10T00:00:00Z",
      "    @spec.Turn.R1: Turn.spec R1 links its Plan items. Items linked instead of copied.",
      "",
      "note 2026-11-11T00:00:00Z",
      "    @spec.WriteLanes.R4: WriteLanes R4 reworded to agree with R14. R4 said one thing; R14 said another. R4 now agrees.",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    result.failures.map(({ label, reason }) => ({ label, reason })),
    [{ label: "Undated section", reason: "no date in the heading" }],
  );
});
