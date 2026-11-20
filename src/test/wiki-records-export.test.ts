import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { allOutput, cli, cliProcess, json, read, repo } from "./wiki-records-fixture.js";

// Section I of wiki/proposals/2026-11-20-wiki-records-tests.md: export and import.

type Envelope = { files: { path: string; content: string }[] };

/** Exports a repository holding `files`, imports the envelope into an empty one, and compares. */
async function roundTrip(t: test.TestContext, files: Record<string, string>) {
  const source = await repo(t, files);
  const exported = await cli(["export", "--root", source]);
  assert.equal(exported.status, 0, allOutput(exported));
  const envelope = json(exported) as unknown as Envelope;
  for (const [path, content] of Object.entries(files)) {
    const entry = envelope.files.find((candidate) => candidate.path === path);
    assert.ok(entry !== undefined, `${path} is in the envelope`);
    assert.equal(entry.content, content);
  }

  const sandbox = await mkdtemp(join(tmpdir(), "wiki-records-import-"));
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const target = join(sandbox, "empty");
  await mkdir(target);
  const imported = cliProcess(sandbox, ["import", "--root", target], exported.stdout);
  assert.equal(imported.status, 0, imported.stdout + imported.stderr);
  for (const [path, content] of Object.entries(files)) {
    assert.equal(await read(target, path), content, path);
  }
}

test("I1 export carries Markdown records with path and full text, and import recreates them byte-identically", async (t) => {
  await roundTrip(t, {
    "wiki/proposals/2026-11-19-rules.md": [
      "---",
      "proposal rules",
      "status accepted user 2026-11-20",
      "    proposed 2026-11-19",
      "---",
      "# Rules on machines",
      "",
      "- **Two rule kinds** [decided: user 2026-11-20]: `invariants` and `turns`.",
      "",
      "A second paragraph, with trailing spaces kept.  ",
      "",
    ].join("\n"),
    "wiki/conventions/fixtures.md": "---\nconvention fixtures\n---\n# Fixtures\n",
  });
});

test("I2 export and import keep a CRLF file, a file without a final newline, and a --- thematic break byte-identical", async (t) => {
  await roundTrip(t, {
    "wiki/notes/crlf.md": "# Windows\r\n\r\nLine one.\r\nLine two.\r\n",
    "wiki/notes/no-newline.md": "# No final newline\n\nLast line",
    "wiki/notes/break.md": "# Break\n\ntext\n\n---\n\nmore text after a thematic break\n",
    "wiki/proposals/2026-11-19-rules.md":
      "---\nproposal rules\nstatus proposed 2026-11-19\n---\n# Rules\n\nabove\n\n---\n\nbelow\n",
  });
});
