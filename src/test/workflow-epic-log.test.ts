import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { checkRepositoryWithDiscovery } from "../checked-repository.js";
import { readCheckedRepositoryLinks } from "../checked-repository.js";
import { analyzeEpicLogArtifact } from "../workflow-artifacts.js";
import { createWorkflowApplicationService } from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";
import { cleanupTombstones, renameLogicalId } from "../workflow-mutations.js";
import { writeFile } from "./helpers/index-file.js";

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

const epic = (notes: readonly string[] = []) =>
  [
    "epic         V3",
    "title        Flow",
    "status       active",
    "description",
    "    Build @task.V3.T1.",
    ...notes,
    "",
  ].join("\n");

const log = (notes: readonly string[], id = "V3") =>
  [`log ${id}`, ...notes, ""].join("\n");

const firstNotes = [
  "note 2026-11-09T03:15:00Z",
  "    Decision (agent, 2026-11-09): reset per record.",
  "    Why: no data lost.",
  "    Reverse: reset every record.",
  "note 2026-11-09T04:00:00Z",
  "    Opened phase P1 for @task.V3.T1.",
];

const phase = [
  "phase P1",
  "title First",
  "tasks",
  "    T1",
  "        title        Admit records",
  "        status       open",
  "        priority     high",
  "    T2",
  "        title        Old work",
  "        status       tombstone",
  "        priority     low",
  "        deletion_reason",
  "            Replaced by T1.",
  "        cleanup_when_unreferenced true",
  "",
].join("\n");

async function repository(
  t: test.TestContext,
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-epic-log-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries({
    "workflow/spec.index": "",
    "workflow/tasks/V3/P1.task": phase,
    ...files,
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents);
  }
  return root;
}

async function diagnostics(root: string) {
  const checked = await checkRepositoryWithDiscovery(root);
  return {
    errors: checked.result.diagnostics.map(({ code, filePath, line }) => ({
      code,
      filePath,
      line,
    })),
    warnings: (readCheckedRepositoryLinks(checked)?.warnings ?? []).map(
      ({ code, filePath, line }) => ({ code, filePath, line }),
    ),
  };
}

test("an Epic's notes in log.task are its notes in show, status and decisions", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
    "workflow/tasks/V3/log.task": log(firstNotes),
  });
  assert.deepEqual(await diagnostics(root), { errors: [], warnings: [] });

  const show = await cli([
    "show",
    "@epic.V3",
    "--notes",
    "all",
    "--root",
    root,
  ]);
  assert.equal(show.status, 0, show.stderr);
  assert.match(
    show.stdout,
    /Notes:\n {4}2026-11-09T03:15:00Z Decision \(agent/,
  );
  assert.match(show.stdout, /2026-11-09T04:00:00Z Opened phase P1/);

  const json = await cli(["show", "@epic.V3", "--json", "--root", root]);
  assert.deepEqual(
    (
      JSON.parse(json.stdout) as { epic: { notes: { timestamp: string }[] } }
    ).epic.notes.map(({ timestamp }) => timestamp),
    ["2026-11-09T03:15:00Z", "2026-11-09T04:00:00Z"],
  );

  const status = await service.execute({
    version: 1,
    op: "query.status",
    root,
    input: {},
  });
  assert.ok(status.ok);
  assert.deepEqual(
    status.data.epics[0]?.lastNotes.map(({ timestamp }) => timestamp),
    ["2026-11-09T03:15:00Z", "2026-11-09T04:00:00Z"],
  );
  assert.deepEqual(
    status.data.agentDecisions.map(({ filePath, line }) => ({
      filePath,
      line,
    })),
    [{ filePath: "workflow/tasks/V3/log.task", line: 3 }],
  );
  assert.equal(
    analyzeEpicLogArtifact(log(firstNotes), "workflow/tasks/V3/log.task")
      .formatted,
    log(firstNotes),
  );
});

test("check rejects notes in both files, a mismatched header, non-note lines and a log without an Epic", async (t) => {
  const both = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(firstNotes.slice(0, 4)),
    "workflow/tasks/V3/log.task": log(firstNotes.slice(4)),
  });
  assert.deepEqual((await diagnostics(both)).errors, [
    {
      code: "EPIC_NOTES_IN_BOTH",
      filePath: "workflow/tasks/V3/log.task",
      line: 2,
    },
  ]);

  const mismatched = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
    "workflow/tasks/V3/log.task": log(firstNotes, "V4"),
  });
  assert.deepEqual((await diagnostics(mismatched)).errors, [
    {
      code: "EPIC_LOG_ID_PATH_MISMATCH",
      filePath: "workflow/tasks/V3/log.task",
      line: 1,
    },
  ]);

  const extra = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
    "workflow/tasks/V3/log.task": log(["title Not a note", ...firstNotes]),
  });
  assert.deepEqual((await diagnostics(extra)).errors, [
    {
      code: "EPIC_LOG_FIELD",
      filePath: "workflow/tasks/V3/log.task",
      line: 2,
    },
  ]);

  const orphanLog = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
    "workflow/tasks/V9/log.task": log(firstNotes, "V9"),
  });
  assert.deepEqual((await diagnostics(orphanLog)).errors, [
    {
      code: "EPIC_LOG_WITHOUT_EPIC",
      filePath: "workflow/tasks/V9/log.task",
      line: 1,
    },
  ]);

  const unordered = analyzeEpicLogArtifact(
    log([...firstNotes.slice(4), ...firstNotes.slice(0, 4)]),
    "workflow/tasks/V3/log.task",
  );
  assert.deepEqual(
    unordered.diagnostics.map(({ code, line }) => ({ code, line })),
    [{ code: "EPIC_NOTE_ORDER", line: 4 }],
  );
});

test("a log.task outside an Epic folder is not discovered", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
    "docs/log.task": "anything at all\n",
    "workflow/log.task": "anything at all\n",
  });
  assert.deepEqual(await diagnostics(root), { errors: [], warnings: [] });
});

test("edit appends a note to the log, creates one, or keeps a legacy Epic's notes in place", async (t) => {
  const existing = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
    "workflow/tasks/V3/log.task": log(firstNotes),
  });
  const appended = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2026-11-09T05:00:00Z",
    "--text",
    "note=Third note.",
    "--root",
    existing,
  ]);
  assert.equal(appended.status, 0, appended.stderr);
  assert.match(appended.stdout, /workflow\/tasks\/V3\/log\.task/);
  assert.equal(
    await readFile(join(existing, "workflow/tasks/V3/log.task"), "utf8"),
    log([...firstNotes, "note 2026-11-09T05:00:00Z", "    Third note."]),
  );
  assert.equal(
    await readFile(join(existing, "workflow/tasks/V3/epic.task"), "utf8"),
    epic(),
  );

  const fresh = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
  });
  const created = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2026-11-09T05:00:00Z",
    "--text",
    "note=First note.",
    "--set",
    "status=done",
    "--root",
    fresh,
  ]);
  assert.equal(created.status, 0, created.stderr);
  assert.equal(
    await readFile(join(fresh, "workflow/tasks/V3/log.task"), "utf8"),
    log(["note 2026-11-09T05:00:00Z", "    First note."]),
  );
  assert.match(
    await readFile(join(fresh, "workflow/tasks/V3/epic.task"), "utf8"),
    /^status {7}done$/m,
  );
  assert.deepEqual(await diagnostics(fresh), { errors: [], warnings: [] });

  const legacy = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(firstNotes),
  });
  const kept = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2026-11-09T05:00:00Z",
    "--text",
    "note=Legacy note.",
    "--root",
    legacy,
  ]);
  assert.equal(kept.status, 0, kept.stderr);
  assert.equal(
    await readFile(join(legacy, "workflow/tasks/V3/epic.task"), "utf8"),
    epic([...firstNotes, "note 2026-11-09T05:00:00Z", "    Legacy note."]),
  );
  await assert.rejects(stat(join(legacy, "workflow/tasks/V3/log.task")));

  const early = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2026-11-09T01:00:00Z",
    "--text",
    "note=Too early.",
    "--root",
    existing,
  ]);
  assert.equal(early.status, 1);
  assert.match(early.stdout + early.stderr, /EPIC_NOTE_ORDER/);
});

test("a dangling link in the log is a warning; in the Epic file it is an error", async (t) => {
  const inLog = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
    "workflow/tasks/V3/log.task": log([
      "note 2026-11-09T03:15:00Z",
      "    Retired @task.V3.T9 and code:src/gone.ts.",
    ]),
  });
  assert.deepEqual(await diagnostics(inLog), {
    errors: [],
    warnings: [
      {
        code: "UNRESOLVED_CODE_LINK",
        filePath: "workflow/tasks/V3/log.task",
        line: 3,
      },
      {
        code: "UNRESOLVED_PROSE_REFERENCE",
        filePath: "workflow/tasks/V3/log.task",
        line: 3,
      },
    ],
  });
  const check = await cli(["check", "--root", inLog]);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stderr + check.stdout, /Warning: .*log\.task:3/);

  const stale = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2026-11-09T05:00:00Z",
    "--text",
    "note=Still on @task.V3.T1.",
    "--root",
    inLog,
  ]);
  assert.equal(stale.status, 0, "old warnings do not block a new note");
  const fresh = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2026-11-09T06:00:00Z",
    "--text",
    "note=Now on @task.V3.T77.",
    "--root",
    inLog,
  ]);
  assert.equal(fresh.status, 1, "a new note's links must resolve when written");
  assert.match(
    fresh.stderr,
    /log\.task \(--set note, --text note\): UNRESOLVED_PROSE_REFERENCE/,
  );

  const inEpic = await repository(t, {
    "workflow/tasks/V3/epic.task": epic([
      "note 2026-11-09T03:15:00Z",
      "    Retired @task.V3.T9 and code:src/gone.ts.",
    ]).replace("Build @task.V3.T1.", "Build @task.V3.T1 and @task.V3.T8."),
  });
  assert.deepEqual(
    await diagnostics(inEpic),
    {
      errors: [
        {
          code: "UNRESOLVED_PROSE_REFERENCE",
          filePath: "workflow/tasks/V3/epic.task",
          line: 5,
        },
      ],
      warnings: [
        {
          code: "UNRESOLVED_CODE_LINK",
          filePath: "workflow/tasks/V3/epic.task",
          line: 7,
        },
        {
          code: "UNRESOLVED_PROSE_REFERENCE",
          filePath: "workflow/tasks/V3/epic.task",
          line: 7,
        },
      ],
    },
    "a legacy Epic's note links are warnings; its description's are errors",
  );
});

test("a legacy Epic note's link keeps a tombstone too", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic([
      "note 2026-11-09T03:15:00Z",
      "    Tombstoned @task.V3.T2.",
    ]),
  });
  assert.equal(
    (await cleanupTombstones(root, { dryRun: true })).removedTaskCount,
    0,
  );
});

test("a header-only log beside a legacy Epic leaves new notes in the Epic file", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(firstNotes),
    "workflow/tasks/V3/log.task": log([]),
  });
  const result = await cli([
    "edit",
    "@epic.V3",
    "--set",
    "note=2026-11-09T05:00:00Z",
    "--text",
    "note=Still legacy.",
    "--root",
    root,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    await readFile(join(root, "workflow/tasks/V3/epic.task"), "utf8"),
    epic([...firstNotes, "note 2026-11-09T05:00:00Z", "    Still legacy."]),
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/V3/log.task"), "utf8"),
    log([]),
  );
  assert.deepEqual(await diagnostics(root), { errors: [], warnings: [] });
});

test("a link from the log keeps its target from being an orphan and keeps a tombstone", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
    "workflow/tasks/V3/log.task": log([
      "note 2026-11-09T03:15:00Z",
      "    Tombstoned @task.V3.T2; kept for the record.",
    ]),
  });
  const orphans = await service.execute({
    version: 1,
    op: "query.links",
    root,
    input: { mode: "orphans" },
  });
  assert.ok(orphans.ok);
  assert.deepEqual(
    (orphans.data.orphans ?? []).map(({ id }) => id),
    [],
    "T1 is linked from the description, T2 only from the log",
  );
  const cleanup = await cleanupTombstones(root, { dryRun: true });
  assert.deepEqual(cleanup.diagnostics, []);
  assert.equal(cleanup.removedTaskCount, 0);

  const unlinked = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
    "workflow/tasks/V3/log.task": log([
      "note 2026-11-09T03:15:00Z",
      "    Quiet.",
    ]),
  });
  assert.equal(
    (await cleanupTombstones(unlinked, { dryRun: true })).removedTaskCount,
    1,
  );
});

test("an Epic rename moves its log and renames its header", async (t) => {
  const root = await repository(t, {
    "workflow/tasks/V3/epic.task": epic(),
    "workflow/tasks/V3/log.task": log(firstNotes),
  });
  const result = await renameLogicalId(root, {
    kind: "epic",
    oldId: "V3",
    newId: "V4",
  });
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.written, true);
  assert.equal(
    await readFile(join(root, "workflow/tasks/V4/log.task"), "utf8"),
    log(firstNotes, "V4").replace("@task.V3.T1", "@task.V4.T1"),
  );
  assert.deepEqual(await diagnostics(root), { errors: [], warnings: [] });
});
