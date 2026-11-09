import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { checkRepository } from "../repository-check.js";
import {
  linksToTarget,
  workflowLinkReport,
  workflowStatus,
} from "../workflow-wiki.js";
import { writeFile } from "./helpers/index-file.js";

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
    "skill        to-loop@9b1dd09",
    "note 2026-11-09T03:15:00Z",
    "    Decision (agent, 2026-11-09): reset per record.",
    "    Why: no data lost.",
    "    Reverse: reset every record; one rule.",
    "    User's read: pending.",
    "",
    "note 2026-11-09T04:00:00Z",
    "    Decision (user, 2026-11-09): keep notes in the Epic.",
    "    User's read: done.",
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
    "workflow/config.json": '{"skills": {"roots": ["skills-a", "skills-b"]}}\n',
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
    linksToTarget(report, "@plan.Road.O1").map(
      ({ filePath, line, via }) => `${filePath}:${line} ${via}`,
    ),
    [
      "workflow/tasks/V3/P1.task:8 satisfies",
      "workflow/tasks/V3/epic.task:1 prose",
    ],
  );
  assert.deepEqual(
    linksToTarget(report, "@task.V3.T1").map(({ written }) => written),
    ["@T1"],
  );
  assert.deepEqual(
    linksToTarget(report, "code:src/turn.ts").map(({ target }) => target),
    ["code:src/turn.ts#admit"],
  );
  assert.deepEqual(
    linksToTarget(report, "skill:policy-records").map(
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

test("a dangling code, skill, heading or applies link fails check and is listed", async (t) => {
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

  assert.deepEqual(result.diagnostics.map(({ code }) => code).sort(), [
    "UNRESOLVED_CODE_LINK",
    "UNRESOLVED_CODE_LINK",
    "UNRESOLVED_CODE_LINK",
    "UNRESOLVED_SKILL_LINK",
    "UNRESOLVED_SKILL_LINK",
    "UNRESOLVED_SKILL_LINK",
  ]);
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
    "workflow/config.json": '{"skills": {"roots": "skills-a"}}\n',
  });
  assert.ok(
    (await checkRepository(invalid)).diagnostics.some(
      ({ code }) => code === "WORKFLOW_CONFIG",
    ),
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
        loop: "to-loop@9b1dd09",
        notes: ["2026-11-09T03:15:00Z", "2026-11-09T04:00:00Z"],
      },
    ],
  );
  assert.deepEqual(
    status.pendingReads.map(({ judge, text, line }) => ({ judge, text, line })),
    [{ judge: "agent", text: "reset per record.", line: 7 }],
  );
  assert.deepEqual(status.ready, [
    { id: "@task.V3.T1", title: "Admit records" },
  ]);
  assert.equal(status.dangling, 0);
  assert.equal(status.orphans, 2);
});
