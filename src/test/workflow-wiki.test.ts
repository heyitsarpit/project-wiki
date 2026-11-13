import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { checkRepository } from "../repository-check.js";
import { createWorkflowApplicationService } from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";
import { writeFile } from "./helpers/index-file.js";
import { CLI_NAME } from "../workflow-cli/program.js";

const service = createWorkflowApplicationService();

async function queryLinks(
  root: string,
  mode: "links" | "dangling" | "orphans",
  target?: string,
) {
  const result = await service.execute({
    version: 1,
    op: "query.links",
    root,
    input: target === undefined ? { mode } : { mode, target },
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

async function workflowLinkReport(root: string) {
  return {
    root,
    dangling: (await queryLinks(root, "dangling")).links ?? [],
    orphans: (await queryLinks(root, "orphans")).orphans ?? [],
  };
}

async function linksTo(root: string, target: string) {
  return (await queryLinks(root, "links", target)).links ?? [];
}

async function workflowStatus(root: string) {
  const result = await service.execute({
    version: 1,
    op: "query.status",
    root,
    input: {},
  });
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
}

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

const plan = [
  "plan Road",
  "title  Road",
  "goal",
  "    Ship the road.",
  "",
  "outcomes",
  "    O1  The road is open.",
  "    O2  Nobody links here.",
  "",
].join("\n");

const epic = (extra: readonly string[] = []) =>
  [
    "epic         V3",
    "title        Flow",
    "status       active",
    "description",
    "    Goal: @plan.Road.O1. Method: skill:policy-testing#audit-a-suite.",
    "skill        skills-a@9b1dd09",
    "note 2026-11-09T03:15:00Z",
    "    Decision (agent, 2026-11-09): reset per record.",
    "    Why: no data lost.",
    "    Reverse: reset every record; one rule.",
    "",
    "note 2026-11-09T04:00:00Z",
    "    Decision (user, 2026-11-09): keep notes in the Epic.",
    ...extra,
    "",
  ].join("\n");

const phase = [
  "phase P1",
  "title First",
  "tasks",
  "    T1",
  "        title        Admit records",
  "        status       open",
  "        priority     high",
  "        satisfies    [@plan.Road.O1]",
  "        description",
  "            Change code:src/turn.ts#admit. See @T1 and @epic.V3.",
  "",
].join("\n");

const skill = (name: string, applies: string, body: string) =>
  `---\nname: ${name}\ndescription: Fixture.\nmetadata:\n  kind: policy\n  applies: [${applies}]\n---\n\n${body}`;

async function repository(
  t: test.TestContext,
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-wiki-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries({
    "workflow/spec.index": "",
    "workflow/config.json": '{"skills": ["skills-a", "skills-b"]}\n',
    "workflow/plans/Road.plan": plan,
    "workflow/tasks/V3/epic.task": epic(),
    "workflow/tasks/V3/P1.task": phase,
    "src/turn.ts": "export function admit() {}\n",
    "skills-a/policy-testing/SKILL.md": skill(
      "policy-testing",
      "policy-records",
      "# Testing\n\n## Audit a suite\n",
    ),
    "skills-b/policy-records/SKILL.md": skill(
      "policy-records",
      "",
      "# Records\n",
    ),
    ...files,
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents, "utf8");
  }
  return root;
}

test("code and skill links resolve, and check passes", async (t) => {
  const root = await repository(t, {});

  assert.deepEqual((await checkRepository(root)).diagnostics, []);
});

test("refs lists every link to an id, a file and a skill, with file and line", async (t) => {
  const root = await repository(t, {});
  const report = await workflowLinkReport(root);

  assert.deepEqual(
    (await linksTo(root, "@plan.Road.O1")).map(
      ({ filePath, line, via }) => `${filePath}:${line} ${via}`,
    ),
    [
      "workflow/tasks/V3/P1.task:8 satisfies",
      "workflow/tasks/V3/epic.task:5 prose",
    ],
  );
  assert.deepEqual(
    (await linksTo(root, "@task.V3.T1")).map(({ written }) => written),
    ["@T1"],
  );
  assert.deepEqual(
    (await linksTo(root, "code:src/turn.ts")).map(({ target }) => target),
    ["code:src/turn.ts#admit"],
  );
  assert.deepEqual(
    (await linksTo(root, "skill:policy-records")).map(
      ({ filePath, via }) => `${filePath} ${via}`,
    ),
    ["skills-a/policy-testing/SKILL.md metadata.applies"],
  );
  assert.deepEqual(
    report.orphans.map(({ id }) => id),
    ["@plan.Road", "@plan.Road.O2"],
  );
  assert.deepEqual(report.dangling, []);
});

test("a dangling code, skill, heading or applies link is listed; outside a note it fails check", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic([
      "note 2026-11-09T05:00:00Z",
      "    See code:src/turn.ts#gone, code:src/nope.ts, code:../outside.ts,",
      "    skill:policy-testing#no-such-heading and skill:policy-missing.",
    ]),
    "skills-b/policy-records/SKILL.md": skill(
      "policy-records",
      "policy-deleted",
      "# Records\n",
    ),
  });

  const result = await checkRepository(root);
  const report = await workflowLinkReport(root);

  assert.deepEqual(
    result.diagnostics.map(({ code, filePath }) => `${code} ${filePath}`),
    ["UNRESOLVED_SKILL_LINK skills-b/policy-records/SKILL.md"],
    "the note's dangling links are warnings; the applies link is an error",
  );
  assert.deepEqual(report.dangling.map(({ target }) => target).sort(), [
    "code:../outside.ts",
    "code:src/nope.ts",
    "code:src/turn.ts#gone",
    "skill:policy-deleted",
    "skill:policy-missing",
    "skill:policy-testing#no-such-heading",
  ]);
});

test("the first skills root that has a skill wins, and no roots means no skills", async (t) => {
  const first = await repository(t, {
    "skills-b/policy-testing/SKILL.md": skill(
      "policy-testing",
      "",
      "# Other\n",
    ),
  });
  assert.deepEqual((await checkRepository(first)).diagnostics, []);

  const none = await repository(t, { "workflow/config.json": "{}\n" });
  assert.deepEqual(
    (await checkRepository(none)).diagnostics.map(({ code }) => code),
    ["UNRESOLVED_SKILL_LINK"],
  );

  const invalid = await repository(t, {
    "workflow/config.json": '{"skills": "skills-a"}\n',
  });
  assert.ok(
    (await checkRepository(invalid)).diagnostics.some(
      ({ code }) => code === "WORKFLOW_CONFIG",
    ),
  );

  const old = await repository(t, {
    "workflow/config.json": '{"skills": {"roots": ["skills-a"]}}\n',
  });
  assert.ok(
    (await checkRepository(old)).diagnostics.some(
      ({ code }) => code === "WORKFLOW_CONFIG",
    ),
  );

  const missing = await repository(t, {
    "workflow/config.json":
      '{"skills": ["skills-a", "skills-b", "skills-gone"]}\n',
  });
  const missingDiagnostics = (await checkRepository(missing)).diagnostics;
  assert.deepEqual(
    missingDiagnostics.map(({ code }) => code),
    ["WORKFLOW_CONFIG"],
  );
  assert.match(
    missingDiagnostics[0]!.message,
    /skills-gone is not a directory/,
  );
});

test("status derives loops, pending reads, the ready queue and link health", async (t) => {
  const root = await repository(t, {});

  const status = await workflowStatus(root);

  assert.equal(status.valid, true);
  assert.deepEqual(
    status.epics.map(({ id, loop, lastNotes }) => ({
      id,
      loop,
      notes: lastNotes.map(({ timestamp }) => timestamp),
    })),
    [
      {
        id: "V3",
        loop: "skills-a@9b1dd09",
        notes: ["2026-11-09T03:15:00Z", "2026-11-09T04:00:00Z"],
      },
    ],
  );
  assert.deepEqual(
    status.agentDecisions.map(({ text, line }) => ({ text, line })),
    [{ text: "reset per record.", line: 8 }],
  );
  assert.deepEqual(status.ready, [
    { id: "@task.V3.T1", title: "Admit records" },
  ]);
  assert.equal(status.dangling, 0);
  assert.equal(status.orphans, 2);
});

test("workflow refs prints links, exits 1 on dangling links and on an unknown id", async (t) => {
  const clean = await repository(t, {});

  const linked = await cli(["refs", "@plan.Road.O1", "--root", clean]);
  assert.equal(linked.status, 0);
  assert.equal(
    linked.stdout,
    "@plan.Road.O1 is linked from:\nworkflow/tasks/V3/P1.task:8 satisfies @plan.Road.O1\nworkflow/tasks/V3/epic.task:5 prose @plan.Road.O1\n",
  );

  const unknown = await cli(["refs", "@plan.Road.O9", "--root", clean]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /No object @plan\.Road\.O9 is declared/);

  const none = await cli(["refs", "--dangling", "--root", clean]);
  assert.deepEqual([none.status, none.stdout], [0, "No dangling links.\n"]);

  const broken = await repository(t, {
    "workflow/tasks/V3/P1.task": phase.replace("#admit", "#gone"),
  });
  const dangling = await cli(["refs", "--dangling", "--root", broken]);
  assert.equal(dangling.status, 1);
  assert.equal(
    dangling.stdout,
    "1 dangling link:\nworkflow/tasks/V3/P1.task:10 prose code:src/turn.ts#gone\n",
  );

  const orphans = await cli(["refs", "--orphans", "--json", "--root", clean]);
  assert.equal(orphans.status, 0);
  assert.deepEqual(
    JSON.parse(orphans.stdout).orphans.map(({ id }: { id: string }) => id),
    ["@plan.Road", "@plan.Road.O2"],
  );

  const usage = await cli(["refs", "--dangling", "--orphans", "--root", clean]);
  assert.equal(usage.status, 2);
});

test("workflow status prints the home view and surfaces config errors", async (t) => {
  const root = await repository(t, {});
  const shown = await cli(["status", "--root", root]);
  assert.equal(shown.status, 0);
  assert.match(shown.stdout, /^Repository: valid\n/);
  assert.match(
    shown.stdout,
    /@epic\.V3 \[active\] Flow — loop skills-a@9b1dd09/,
  );
  assert.match(
    shown.stdout,
    new RegExp(
      `Agent decisions: 1 \\(${CLI_NAME} status --decisions prints them\\)\\n`,
    ),
  );
  assert.match(shown.stdout, /Ready: 1\n  @task\.V3\.T1 Admit records\n/);

  const broken = await repository(t, { "workflow/config.json": "{not json\n" });
  const status = await cli(["status", "--root", broken]);
  assert.equal(status.status, 0);
  assert.match(
    status.stdout,
    /WORKFLOW_CONFIG: workflow\/config\.json is not valid JSON/,
  );
  const refs = await cli(["refs", "--dangling", "--root", broken]);
  assert.match(refs.stderr, /WORKFLOW_CONFIG/);
});
