import assert from "node:assert/strict";
import test from "node:test";

import { createWorkflowApplicationService } from "../workflow-application.js";
import { runWorkflowCli } from "../workflow-cli.js";
import { proposal, read, repo } from "./wiki-records-fixture.js";

// A tag date is the date the person reads on their own clock, not the UTC date.

const path = "wiki/proposals/2026-11-19-rules.md";
const service = createWorkflowApplicationService();

async function inZone<T>(zone: string, run: () => Promise<T>): Promise<T> {
  const before = process.env["TZ"];
  process.env["TZ"] = zone;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env["TZ"];
    else process.env["TZ"] = before;
  }
}

test("LD1 --tag and --status stamp the local date, not the UTC date", async (t) => {
  const root = await repo(t, {
    [path]: proposal(
      "rules",
      "proposed 2026-11-19",
      "- **Names** [open: 2026-11-19]: which?",
    ),
  });
  // 20:00 UTC on the 21st is 01:30 on the 22nd in India.
  const now = () => new Date("2026-11-21T20:00:00Z");
  const status = await inZone("Asia/Kolkata", () =>
    runWorkflowCli(
      [
        "edit",
        "@proposal.rules#names",
        "--tag",
        "answered",
        "--by",
        "user",
        "--answer",
        "A",
        "--root",
        root,
      ],
      { applicationService: service, now },
    ),
  );
  assert.equal(status, 0);
  assert.match(await read(root, path), /\[answered: user 2026-11-22; A\]/);

  const west = await inZone("America/Los_Angeles", () =>
    runWorkflowCli(
      [
        "edit",
        "@proposal.rules",
        "--status",
        "accepted",
        "--by",
        "user",
        "--root",
        root,
      ],
      {
        applicationService: service,
        now: () => new Date("2026-11-22T03:00:00Z"),
      },
    ),
  );
  assert.equal(west, 0);
  assert.match(await read(root, path), /status accepted user 2026-11-21/);
});

const ask = "wiki/proposals/2026-11-19-ask.md";
const noteLog = (stamp: string) =>
  [
    "log Road",
    "",
    `note ${stamp}`,
    "    Settled @proposal.ask#names.",
    "",
  ].join("\n");

const maybeAnswered = async (
  zone: string,
  root: string,
): Promise<readonly string[]> =>
  inZone(zone, async () => {
    let out = "";
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => {
      out += chunk.toString();
      return true;
    }) as typeof process.stdout.write;
    try {
      await runWorkflowCli(["lint", "--json", "--root", root], {
        applicationService: service,
      });
    } finally {
      process.stdout.write = write;
    }
    return (
      JSON.parse(out) as { findings: { code: string }[] }
    ).findings.flatMap(({ code }) =>
      code === "QUESTION_MAYBE_ANSWERED" ? [code] : [],
    );
  });

test("LD2 a note's UTC stamp is compared by the local date, like a tag's date", async (t) => {
  const asked = proposal(
    "ask",
    "proposed 2026-11-19",
    "- **Names** [open: 2026-11-22]: which?",
  );
  // 20:00 UTC on the 21st is the 22nd in India and still the 21st in Los Angeles.
  const root = await repo(t, {
    [ask]: asked,
    "wiki/tasks/Road/Road.log": noteLog("2026-11-21T20:00:00Z"),
  });
  assert.deepEqual(await maybeAnswered("Asia/Kolkata", root), [
    "QUESTION_MAYBE_ANSWERED",
  ]);
  assert.deepEqual(await maybeAnswered("America/Los_Angeles", root), []);
});

test("LD3 a task deferred to a date is ready from the start of that local day", async (t) => {
  const root = await repo(t, {
    "wiki/tasks/Road/P1.task": [
      "phase P1",
      "title One",
      "tasks",
      "    T1",
      "        title       Wait",
      "        status      open",
      "        priority    high",
      "        defer_until 2026-11-22",
      "",
    ].join("\n"),
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-21T20:00:00Z") });
  const ready = async (zone: string) =>
    inZone(zone, async () => {
      let out = "";
      const write = process.stdout.write.bind(process.stdout);
      process.stdout.write = ((chunk: string | Uint8Array) => {
        out += chunk.toString();
        return true;
      }) as typeof process.stdout.write;
      try {
        await runWorkflowCli(
          ["list", "task", "--ready", "--json", "--root", root],
          { applicationService: service },
        );
      } finally {
        process.stdout.write = write;
      }
      return (JSON.parse(out) as { tasks: { id: string }[] }).tasks.map(
        ({ id }) => id,
      );
    });
  assert.deepEqual(await ready("Asia/Kolkata"), ["T1"]);
  assert.deepEqual(await ready("America/Los_Angeles"), []);
});
