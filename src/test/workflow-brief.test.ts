import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { checkRepository } from "../repository-check.js";
import { constraintBullets, constraintScope } from "../workflow-brief.js";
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
    const status = await runWorkflowCli(args, { applicationService: service });
    return { status, stdout, stderr };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

test("a constraint's scopes are the text after the last ; of each parenthesis", () => {
  const covers = (bullet: string, phase: string) =>
    constraintScope(bullet, phase);
  assert.deepEqual(
    covers("- Work serially (session, 2026-11-04; whole run).", "P4"),
    {
      scope: "whole run",
      covers: true,
    },
  );
  assert.deepEqual(covers("- Pay first (the user, 2026-11-09; P4).", "P4"), {
    scope: "P4",
    covers: true,
  });
  assert.deepEqual(covers("- Pay first (the user, 2026-11-09; P4).", "P5"), {
    scope: "P4",
    covers: false,
  });
  assert.deepEqual(
    covers("- Test first (memory, 2026-11-04; P3 to P10).", "P4"),
    {
      scope: "P3 to P10",
      covers: true,
    },
  );
  assert.deepEqual(
    covers("- Test first (memory, 2026-11-04; P3 to P10).", "P10"),
    {
      scope: "P3 to P10",
      covers: true,
    },
  );
  assert.deepEqual(
    covers("- Test first (memory, 2026-11-04; P3 to P10).", "P2"),
    {
      scope: "P3 to P10",
      covers: false,
    },
  );
  assert.deepEqual(
    covers("- Clean code (session, 2026-11-04; P3, P4).", "P4"),
    {
      scope: "P3, P4",
      covers: true,
    },
  );
  assert.deepEqual(
    covers("- Ask in rounds (AGENTS.md; memory; whole\n      run).", "P7"),
    { scope: "whole run", covers: true },
    "a scope wrapped onto a continuation line",
  );
  assert.deepEqual(
    covers(
      "- Keys (`round-8` (old), 2026-11-01; P4, P5). Later (memory; P5).",
      "P4",
    ),
    { scope: "P4, P5; P5", covers: true },
    "every scoped parenthesis counts, not only the final one",
  );
  assert.deepEqual(
    covers(
      "- Keys (`round-8`, 2026-11-01; P4, P5). Optional (memory; P5). No tla-ts (memory; whole run).",
      "P9",
    ),
    { scope: "P4, P5; P5; whole run", covers: true },
  );
  assert.deepEqual(covers("- Keys (a; P4, P5). Optional (memory; P5).", "P9"), {
    scope: "P4, P5; P5",
    covers: false,
  });
  assert.deepEqual(
    covers("- Sub-phases (a; P3 to P3b).", "P3a"),
    { scope: "P3 to P3b", covers: true },
    "phases compare in natural id order",
  );
  assert.deepEqual(covers("- Wide (a; P2 to P10).", "P9"), {
    scope: "P2 to P10",
    covers: true,
  });
  assert.deepEqual(covers("- Wide (a; P2 to P10).", "P11"), {
    scope: "P2 to P10",
    covers: false,
  });
  for (const unreadable of [
    "- No parenthesis at all.",
    "- No semicolon (the user, 2026-11-09).",
    "- Odd scope (the user, 2026-11-09; from P3 onwards).",
    "- Half a range (the user; P3 to later).",
    "- Reversed (the user; P10 to P3).",
    "- One readable, one not (a; P4). Then (b; someday).",
  ])
    assert.deepEqual(covers(unreadable, "P4"), { covers: true }, unreadable);
});

test("constraint bullets are read from the ## Constraints section, with continuation lines", () => {
  assert.deepEqual(
    constraintBullets(
      [
        "Intro.",
        "",
        "## Constraints",
        "",
        "- One (a; whole run).",
        "- Two wraps",
        "  onto a second line (b; P4).",
        "- Three has a paragraph",
        "",
        "  after a blank line (c; P5).",
        "",
        "Not indented: ends the list.",
        "",
        "## Authority",
        "",
        "- Not a constraint (c; whole run).",
      ].join("\n"),
    ),
    [
      { text: "- One (a; whole run).", index: 4 },
      { text: "- Two wraps\n  onto a second line (b; P4).", index: 5 },
      {
        text: "- Three has a paragraph\n\n  after a blank line (c; P5).",
        index: 7,
      },
    ],
  );
  assert.deepEqual(constraintBullets("No sections here."), []);
});

const plan = [
  "plan Road",
  "title  Road",
  "goal",
  "    Ship the road.",
  "",
  "outcomes",
  "    O1  The road is open.",
  "        It carries traffic both ways.",
  "    O2  Nobody links here.",
  "",
].join("\n");

const epic = [
  "epic         V3",
  "title        Flow State v3 production",
  "status       active",
  "description",
  "    Records: @plan.Road.",
  "",
  "    ## Scope",
  "",
  "    Bounds: P3 to P4.",
  "",
  "    ## Constraints",
  "",
  "    - No new prototyping (session, 2026-11-04; whole run).",
  "    - The suite and the core are written cleanly, with the prototype open beside them; prototype",
  "      code never moves into the package (session, 2026-11-04; P3, P4).",
  "    - Conformance code stays plain (the user, 2026-11-09; P3).",
  "    - Production features are built test-first (memory, 2026-11-04; P3 to P10).",
  "    - Docs live in `apps/docs/` (session, 2026-11-04; P7).",
  "    - Ask in numbered rounds (AGENTS.md; memory; whole",
  "      run).",
  "    - A rule with no scope at all.",
  "",
  "    ## Authority",
  "",
  "    - Commit locally (the user, 2026-11-09; whole run).",
  "skill        workflow@f6721a4",
  "run",
  "    Run the loop.",
  "",
].join("\n");

const log = [
  "log V3",
  "note 2026-11-09T13:40:00Z",
  "    Summary confirmed by the user.",
  "note 2026-11-09T13:50:00Z",
  "    **Decision (agent, 2026-11-09):** the skeleton runs @task.V3.T16 first.",
  "",
  "    **Why:** every later module builds on it.",
  "",
  "    **Reverse:** build modules first.",
  "note 2026-11-09T13:51:00Z",
  "    **Decision (agent, 2026-11-09):** @spec.Turn.R2 holds for every turn.",
  "note 2026-11-09T13:52:00Z",
  "    **Decision (agent, 2026-11-09):** @plan.Road.O2 is out of scope.",
  "note 2026-11-09T13:53:00Z",
  "    @spec.Turn is the guide for every turn.",
  "",
].join("\n");

const p3 = [
  "phase P3",
  "title Suite",
  "tasks",
  "    T15",
  "        title     Suite proven",
  "        status    done",
  "        priority  high",
  "",
].join("\n");

const p4 = (description: string) =>
  [
    "phase P4",
    "title Core",
    "description",
    "    **Goal:** the production runtime.",
    "",
    "    **Gates:**",
    "",
    "    - falsify on the production adapter.",
    "",
    "    **Exit criteria:** the suite passes on production alone.",
    "tasks",
    "    T16",
    "        title         The Pay path end to end on production",
    "        status        open",
    "        priority      high",
    "        blocked_by    [@task.V3.T15]",
    "        derives_from  [@plan.Road.O1]",
    "        description",
    `            ${description}`,
    "        acceptance",
    "            The Pay cases pass on production.",
    "",
  ].join("\n");

const turn = [
  "spec Turn",
  "status      proposed",
  "basis       guide",
  "location    src",
  "requirements",
  "    R1",
  "        source  The design.",
  "        must    A turn is synchronous.",
  "    R2",
  "        source  The design.",
  "        must    A turn returns work as data.",
  "coverage",
  "    @R1",
  "        enforced_by  the type checker",
  "        proven_by    [@T1]",
  "    @R2",
  "        enforced_by  the driver",
  "        proven_by    [@T1]",
  "tests",
  "    T1  Runs one turn.",
  "",
].join("\n");

const compile = [
  "spec Compile",
  "status        proposed",
  "basis         guide",
  "location      src",
  "derives_from  [@task.V3.T16]",
  "requirements",
  "    R1",
  "        source  The design.",
  "        must    Compiled is data.",
  "coverage",
  "    @R1",
  "        enforced_by  the compiler",
  "        proven_by    [@T1]",
  "tests",
  "    T1  Compiles one machine.",
  "",
].join("\n");

async function repository(
  t: test.TestContext,
  description = "Build it: read @spec.Turn.R2 and @spec.Turn.R1, then @spec.Turn.R2 again.",
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-brief-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries({
    "wiki/plans/Road.plan": plan,
    "wiki/tasks/V3/epic.task": epic,
    "wiki/tasks/V3/log.task": log,
    "wiki/tasks/V3/P3.task": p3,
    "wiki/tasks/V3/P4.task": p4(description),
    "wiki/specs/Turn.spec": turn,
    "wiki/specs/Compile.spec": compile,
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  return root;
}

test("brief prints the Task, its phase card, linked Specs, constraints in scope and notes", async (t) => {
  const root = await repository(t);
  assert.deepEqual((await checkRepository(root)).diagnostics, []);

  const json = await cli(["brief", "@task.V3.T16", "--json", "--root", root]);
  assert.equal(json.status, 0, json.stderr);
  const brief = JSON.parse(json.stdout) as {
    ok: boolean;
    valid: boolean;
    task: { id: string; line: number; filePath: string };
    phase: { id: string; description: string; line: number };
    specs: {
      id: string;
      via: string;
      filePath: string;
      line: number;
      title: string;
      text?: string;
    }[];
    constraints: { line: number; scope?: string; text: string }[];
    notes: { timestamp: string; filePath: string; line: number }[];
    missing: unknown[];
  };
  assert.equal(brief.ok, true);
  assert.equal(brief.valid, true);
  assert.deepEqual(
    [brief.task.id, brief.task.filePath, brief.task.line],
    ["T16", "wiki/tasks/V3/P4.task", 12],
  );
  assert.equal(brief.phase.id, "P4");
  assert.match(brief.phase.description, /\*\*Exit criteria:\*\*/);
  assert.deepEqual(
    brief.specs.map(({ id, via, filePath, line }) => ({
      id,
      via,
      filePath,
      line,
    })),
    [
      {
        id: "@plan.Road.O1",
        via: "derives_from",
        filePath: "wiki/plans/Road.plan",
        line: 7,
      },
      {
        id: "@spec.Turn.R2",
        via: "prose",
        filePath: "wiki/specs/Turn.spec",
        line: 9,
      },
      {
        id: "@spec.Turn.R1",
        via: "prose",
        filePath: "wiki/specs/Turn.spec",
        line: 6,
      },
      {
        id: "@spec.Compile",
        via: "spec-trace",
        filePath: "wiki/specs/Compile.spec",
        line: 1,
      },
    ],
  );
  assert.deepEqual(
    brief.specs.map(({ title }) => title),
    [
      "The road is open.",
      "A turn returns work as data.",
      "A turn is synchronous.",
      "src, 1 requirement, 1 test",
    ],
    "a link carries one short line, never its body",
  );
  assert.ok(brief.specs.every((item) => item.text === undefined));
  assert.deepEqual(
    brief.constraints.map(({ line, scope }) => ({ line, scope })),
    [
      { line: 13, scope: "whole run" },
      { line: 14, scope: "P3, P4" },
      { line: 17, scope: "P3 to P10" },
      { line: 19, scope: "whole run" },
      { line: 21, scope: undefined },
    ],
  );
  assert.equal(
    brief.constraints[1]!.text,
    "- The suite and the core are written cleanly, with the prototype open beside them; prototype\n  code never moves into the package (session, 2026-11-04; P3, P4).",
  );
  assert.deepEqual(
    brief.notes.map(({ timestamp, filePath, line }) => ({
      timestamp,
      filePath,
      line,
    })),
    [
      {
        timestamp: "2026-11-09T13:50:00Z",
        filePath: "wiki/tasks/V3/log.task",
        line: 4,
      },
      {
        timestamp: "2026-11-09T13:51:00Z",
        filePath: "wiki/tasks/V3/log.task",
        line: 10,
      },
      {
        timestamp: "2026-11-09T13:53:00Z",
        filePath: "wiki/tasks/V3/log.task",
        line: 14,
      },
    ],
  );
  assert.deepEqual(brief.missing, []);

  const human = await cli(["brief", "@task.V3.T16", "--root", root]);
  assert.equal(human.status, 0, human.stderr);
  const headings = human.stdout
    .split("\n")
    .filter((line) => /^[A-Z][a-z]+$/.test(line));
  assert.deepEqual(headings, [
    "Phase",
    "Task",
    "Links",
    "Constraints",
    "Notes",
  ]);
  assert.match(
    human.stdout,
    /^@spec\.Turn\.R2 wiki\/specs\/Turn\.spec:9 \(prose\) A turn returns work as data\.$/m,
  );
  assert.doesNotMatch(human.stdout, /source {2}The design|Compiled is data/);
  assert.match(
    human.stdout,
    /^2026-11-09T13:51:00Z wiki\/tasks\/V3\/log\.task:10 \*\*Decision \(agent, 2026-11-09\):\*\* @spec\.Turn\.R2 holds for every turn\.$/m,
  );
  assert.doesNotMatch(human.stdout, /Why:|Reverse:/);
  assert.match(
    human.stdout,
    /^@task\.V3\.T16 \[open high\] The Pay path end to end on production \(P4\)\n {2}File: wiki\/tasks\/V3\/P4\.task:12$/m,
  );
  assert.match(
    human.stdout,
    /^@spec\.Compile wiki\/specs\/Compile\.spec:1 \(spec-trace\) src, 1 requirement, 1 test$/m,
  );
  assert.match(
    human.stdout,
    /^wiki\/tasks\/V3\/epic\.task:21 \(scope not read; included\)$/m,
  );
  assert.doesNotMatch(
    human.stdout,
    /Conformance code stays plain|Docs live|Commit locally/,
  );
});

test("show opens one Spec or Plan item with its place", async (t) => {
  const root = await repository(t);
  const spec = await cli(["show", "@spec.Turn.R2", "--root", root]);
  assert.equal(spec.status, 0, spec.stderr);
  assert.equal(
    spec.stdout,
    "@spec.Turn.R2 wiki/specs/Turn.spec:9\n  R2\n      source  The design.\n      must    A turn returns work as data.\n",
  );
  const plan = await cli(["show", "@plan.Road.O1", "--root", root]);
  assert.equal(plan.status, 0, plan.stderr);
  assert.equal(
    plan.stdout,
    "@plan.Road.O1 wiki/plans/Road.plan:7\n  O1  The road is open.\n      It carries traffic both ways.\n",
  );
  const json = await cli(["show", "@spec.Turn.R1", "--json", "--root", root]);
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).item.line, 6);
  const gone = await cli(["show", "@spec.Turn.R9", "--root", root]);
  assert.equal(gone.status, 1);
  assert.match(gone.stdout + gone.stderr, /does not resolve/);
  const tree = await cli(["show", "@spec.Turn.R2", "--tree", "--root", root]);
  assert.equal(tree.status, 2, "--tree is a usage error on an item");
});

test("a whole linked Spec absorbs its objects, and a note linking an object of it counts", async (t) => {
  const root = await repository(t, "Read @spec.Turn and @spec.Turn.R1.");
  const result = await service.execute({
    version: 1,
    op: "query.brief",
    root,
    input: { reference: "@task.V3.T16" },
  });
  assert.ok(result.ok);
  assert.deepEqual(
    result.data.specs.map(({ id }) => id),
    ["@plan.Road.O1", "@spec.Turn", "@spec.Compile"],
  );
  assert.equal(result.data.specs[1]!.title, "src, 2 requirements, 1 test");
  assert.deepEqual(
    result.data.notes.map(({ timestamp }) => timestamp),
    ["2026-11-09T13:50:00Z", "2026-11-09T13:51:00Z", "2026-11-09T13:53:00Z"],
  );
});

test("brief --check exits 1 when a linked record is missing; an unknown Task is not found", async (t) => {
  const root = await repository(t, "Read @spec.Turn.R9 and @spec.Gone.");
  const checked = await cli([
    "brief",
    "@task.V3.T16",
    "--check",
    "--json",
    "--root",
    root,
  ]);
  assert.equal(checked.status, 1);
  const brief = JSON.parse(checked.stdout) as {
    ok: boolean;
    valid: boolean;
    missing: { id: string; via: string }[];
  };
  assert.equal(brief.ok, false);
  assert.equal(brief.valid, false);
  assert.deepEqual(
    brief.missing.map(({ id, via }) => ({ id, via })),
    [
      { id: "@spec.Turn.R9", via: "prose" },
      { id: "@spec.Gone", via: "prose" },
    ],
  );
  const unchecked = await cli(["brief", "@task.V3.T16", "--root", root]);
  assert.equal(unchecked.status, 0);
  assert.match(unchecked.stdout, /^Missing$/m);

  const unknown = await cli(["brief", "@task.V3.T99", "--root", root]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /does not resolve/);
  const notTask = await cli(["brief", "@epic.V3", "--root", root]);
  assert.equal(notTask.status, 1);
  assert.match(notTask.stderr, /Task reference/);
});

test("a note linking the whole Spec of a listed object counts; a sibling object does not", async (t) => {
  const root = await repository(t, "Read @spec.Turn.R1.");
  const result = await service.execute({
    version: 1,
    op: "query.brief",
    root,
    input: { reference: "@task.V3.T16" },
  });
  assert.ok(result.ok);
  assert.deepEqual(
    result.data.specs.map(({ id }) => id),
    ["@plan.Road.O1", "@spec.Turn.R1", "@spec.Compile"],
  );
  assert.deepEqual(
    result.data.notes.map(({ timestamp }) => timestamp),
    ["2026-11-09T13:50:00Z", "2026-11-09T13:53:00Z"],
  );
});
