import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { lintWorkflowSources } from "../workflow-lint.js";
import { formatPlan } from "../workflow-artifacts.js";
import { cmd } from "../workflow-cli/program.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

async function writeRepositoryFile(
  root: string,
  path: string,
  content: string,
): Promise<void> {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
}

function invoke(args: readonly string[], cwd: string) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, XDG_STATE_HOME: join(cwd, "state") },
  });
}

function planWithGoal(goal: string): string {
  return [
    "plan Readable",
    "title Readable records",
    "goal",
    ...goal.split("\n").map((line) => `    ${line}`),
    "decisions",
    "    D53  Keep Plan records durable",
    "        Durable records keep their meaning after the session ends.",
    "    D52  Give decisions a reason",
    "        Readers need the reason behind each choice.",
    "    D54  State the final choice",
    "",
  ].join("\n");
}

test("lint reports every advisory finding from Plan parsing and Markdown tables", () => {
  const plan = planWithGoal(
    [
      "User answer: keep the record clear.",
      "User direction: preserve the decision reason.",
      "Round 3 captured this text.",
      "As discussed, keep it readable.",
      "Per your request, omit session residue.",
    ].join("\n"),
  );
  const longRow = `| ${"x".repeat(100)} | data |`;
  const findings = lintWorkflowSources([
    { path: "wiki/plans/Readable.plan", content: plan },
    {
      path: "wiki/research/exploration.md",
      content: [
        "| Topic | Notes |",
        "| --- | --- |",
        longRow,
        "",
        "```text",
        longRow,
        "```",
      ].join("\n"),
    },
    {
      path: "notes.md",
      content: ["| Topic | Notes |", "| --- | --- |", longRow].join("\n"),
    },
  ]);

  assert.deepEqual(
    findings.map(({ code, file, line }) => ({ code, file, line })),
    [
      {
        code: "PLAN_SESSION_RESIDUE",
        file: "wiki/plans/Readable.plan",
        line: 4,
      },
      {
        code: "PLAN_SESSION_RESIDUE",
        file: "wiki/plans/Readable.plan",
        line: 5,
      },
      {
        code: "PLAN_SESSION_RESIDUE",
        file: "wiki/plans/Readable.plan",
        line: 6,
      },
      {
        code: "PLAN_SESSION_RESIDUE",
        file: "wiki/plans/Readable.plan",
        line: 7,
      },
      {
        code: "PLAN_SESSION_RESIDUE",
        file: "wiki/plans/Readable.plan",
        line: 8,
      },
      {
        code: "PLAN_OBJECT_ORDER",
        file: "wiki/plans/Readable.plan",
        line: 12,
      },
      {
        code: "PLAN_DECISION_WITHOUT_REASON",
        file: "wiki/plans/Readable.plan",
        line: 14,
      },
      {
        code: "MARKDOWN_TABLE_LONG_CELL",
        file: "wiki/research/exploration.md",
        line: 3,
      },
    ],
  );
});

test("lint allows wide tables of short cells and ignores the delimiter row", () => {
  const columns = Array.from(
    { length: 14 },
    (_, index) => `Column ${index + 1}`,
  );
  const header = `| ${columns.join(" | ")} |`;
  const delimiter = `| ${columns.map(() => "-".repeat(70)).join(" | ")} |`;
  const row = `| ${columns.map(() => "short").join(" | ")} |`;
  assert.ok(header.length > 120);
  const findings = lintWorkflowSources([
    {
      path: "wiki/research/wide.md",
      content: [header, delimiter, row, ""].join("\n"),
    },
  ]);
  assert.deepEqual(findings, []);
});

test("lint is advisory by default, strict on request, and leaves check unchanged", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-lint-cli-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const planPath = "wiki/plans/Readable.plan";
  const cleanPlan = formatPlan(
    planWithGoal("Keep durable project decisions."),
    planPath,
  );
  const residuePlan = formatPlan(
    planWithGoal("As discussed, keep durable project decisions."),
    planPath,
  );
  const markdown = [
    "| Topic | Notes |",
    "| --- | --- |",
    `| ${"x".repeat(100)} | data |`,
    "",
    "```markdown",
    `| ${"z".repeat(120)} | fenced |`,
    "```",
    "",
  ].join("\n");
  await writeRepositoryFile(root, planPath, cleanPlan);
  await writeRepositoryFile(root, "wiki/specs/research.md", markdown);

  const checkBefore = invoke(["check", "--root", root, "--json"], root);
  assert.equal(checkBefore.status, 0, checkBefore.stderr);
  await writeRepositoryFile(root, planPath, residuePlan);
  const checkAfter = invoke(["check", "--root", root, "--json"], root);
  assert.equal(checkAfter.status, 0, checkAfter.stderr);
  assert.equal(checkAfter.stdout, checkBefore.stdout);
  assert.deepEqual(JSON.parse(checkAfter.stdout), {
    ok: true,
    command: "check",
    root: resolve(root),
    diagnostics: [],
  });

  const beforePlan = await readFile(join(root, planPath), "utf8");
  const beforeMarkdown = await readFile(
    join(root, "wiki/specs/research.md"),
    "utf8",
  );
  const advisory = invoke(["lint", "--root", root, "--json"], root);
  assert.equal(advisory.status, 0, advisory.stderr);
  assert.equal(advisory.stderr, "");
  const result = JSON.parse(advisory.stdout) as {
    readonly ok: boolean;
    readonly findings: readonly {
      readonly code: string;
      readonly file: string;
    }[];
  };
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.findings.map(({ code, file }) => ({ code, file })),
    [
      { code: "PLAN_SESSION_RESIDUE", file: planPath },
      { code: "PLAN_OBJECT_ORDER", file: planPath },
      { code: "PLAN_DECISION_WITHOUT_REASON", file: planPath },
      { code: "MARKDOWN_TABLE_LONG_CELL", file: "wiki/specs/research.md" },
    ],
  );

  const strict = invoke(["lint", "--strict", "--root", root, "--json"], root);
  assert.equal(strict.status, 1);
  assert.equal(strict.stderr, "");
  assert.equal(
    (JSON.parse(strict.stdout) as { readonly ok: boolean }).ok,
    false,
  );
  assert.equal(await readFile(join(root, planPath), "utf8"), beforePlan);
  assert.equal(
    await readFile(join(root, "wiki/specs/research.md"), "utf8"),
    beforeMarkdown,
  );
});

test("lint rejects combining a positional repository with --root", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-lint-usage-"));
  t.after(async () => rm(root, { recursive: true, force: true }));

  const result = invoke(["lint", root, "--root", root], root);

  assert.equal(result.status, 2);
  assert.ok(result.stderr.includes(`Usage: ${cmd("lint [path]")}`));
});

test("lint reports record lines over 120 characters, and only in plans, tasks and Specs", () => {
  const long = `    ${"word ".repeat(30)}end`;
  const findings = lintWorkflowSources([
    {
      path: "wiki/tasks/V3/log.task",
      content: `log V3\nnote 2026-11-15T10:00:00Z\n${long}\n`,
    },
    { path: "wiki/specs/Turn.spec", content: `spec Turn\n${long}\n` },
    { path: "wiki/plans/Road.plan", content: `plan Road\n${long}\n` },
    { path: "wiki/specs/notes.md", content: `${long}\n` },
    {
      path: "wiki/tasks/V3/short.task",
      content: `log V3\n${"x".repeat(120)}\n`,
    },
  ]);
  assert.deepEqual(
    findings
      .filter(({ code }) => code === "LINE_TOO_LONG")
      .map(({ file, line }) => ({ file, line })),
    [
      { file: "wiki/plans/Road.plan", line: 2 },
      { file: "wiki/specs/Turn.spec", line: 2 },
      { file: "wiki/tasks/V3/log.task", line: 3 },
    ],
  );
});

test("lint warns when item ids follow a whole-record link in prose, and suggests the item links", () => {
  const findings = lintWorkflowSources([
    {
      path: "wiki/tasks/V3/log.task",
      content: [
        "log V3",
        "note 2026-11-15T10:00:00Z",
        "    Read @spec.Restore (R3) and @plan.Testing.O1 to O4, then @plan.Pending D8.",
        "    Fine: @spec.Restore.R3, @plan.Testing.O1 to @plan.Testing.O4, @plan.Pending.D8 and @task.V3.T16 first.",
        "",
      ].join("\n"),
    },
  ]).filter(({ code }) => code === "LINK_ITEM_IDS_AFTER_RECORD");
  assert.deepEqual(
    findings.map(({ line, message }) => ({ line, message })),
    [
      {
        line: 3,
        message:
          "@spec.Restore is followed by R3, which links nothing; write @spec.Restore.R3.",
      },
      {
        line: 3,
        message:
          "@plan.Testing.O1 is followed by O4, which links nothing; write @plan.Testing.O4.",
      },
      {
        line: 3,
        message:
          "@plan.Pending is followed by D8, which links nothing; write @plan.Pending.D8.",
      },
    ],
  );
});
