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
