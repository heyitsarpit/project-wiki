import assert from "node:assert/strict";
import test from "node:test";

import {
  allOutput,
  check,
  cli,
  json,
  lint,
  proposal,
  read,
  repo,
} from "./wiki-records-fixture.js";

// The optional `description` frontmatter line of a Markdown record: one line saying what it decides or
// asks. Listings print it in place of the title; `wk lint` asks for one on a proposed record.

const rules = "wiki/proposals/2026-11-19-rules.md";
const said = "One name for the ring and the entry.";
const body = "- **Naming** [open: 2026-11-21]: which name?";

test("RD1 a description line is valid frontmatter, written once, and its absence is valid too", async (t) => {
  const root = await repo(t, {
    [rules]: proposal("rules", "proposed 2026-11-19", body, [
      `description ${said}`,
    ]),
    "wiki/proposals/2026-11-19-bare.md": proposal(
      "bare",
      "proposed 2026-11-19",
      "Body.",
    ),
  });
  assert.equal((await check(root)).status, 0);

  const twice = await repo(t, {
    [rules]: proposal("rules", "proposed 2026-11-19", body, [
      `description ${said}`,
      "description Another.",
    ]),
  });
  const result = await check(twice);
  assert.equal(result.status, 1);
  assert.deepEqual(result.codes, ["MARKDOWN_FRONTMATTER"]);
});

test("RD2 the agenda record line prints the description, else the title; JSON carries description", async (t) => {
  const root = await repo(t, {
    [rules]: proposal("rules", "proposed 2026-11-19", body, [
      `description ${said}`,
    ]),
    "wiki/proposals/2026-11-19-plain.md": proposal(
      "plain",
      "proposed 2026-11-19",
      body,
    ),
  });
  const text = await cli(["agenda", "--root", root]);
  assert.equal(text.status, 0, allOutput(text));
  assert.match(
    text.stdout,
    new RegExp(
      `^@proposal\\.rules {2}${said.replace(/\./g, "\\.")} {2}1 open, proposed$`,
      "m",
    ),
  );
  assert.match(
    text.stdout,
    /^@proposal\.plain {2}plain title {2}1 open, proposed$/m,
  );

  const data = json(await cli(["agenda", "--json", "--root", root]));
  const records = data["records"] as {
    address: string;
    description?: string;
    title?: string;
  }[];
  const byAddress = new Map(records.map((entry) => [entry.address, entry]));
  assert.equal(byAddress.get("@proposal.rules")!.description, said);
  assert.equal(byAddress.get("@proposal.rules")!.title, "rules title");
  assert.equal("description" in byAddress.get("@proposal.plain")!, false);
});

test("RD3 list and show print the description in place of the title; JSON carries description", async (t) => {
  const root = await repo(t, {
    [rules]: proposal("rules", "proposed 2026-11-19", body, [
      `description ${said}`,
    ]),
    "wiki/proposals/2026-11-19-plain.md": proposal(
      "plain",
      "proposed 2026-11-19",
      body,
    ),
  });
  const list = await cli(["list", "proposal", "--root", root]);
  assert.match(
    list.stdout,
    /^@proposal\.rules \[proposed 2026-11-19\] One name for the ring/m,
  );
  assert.match(
    list.stdout,
    /^@proposal\.plain \[proposed 2026-11-19\] plain title/m,
  );
  const listed = json(
    await cli(["list", "proposal", "--json", "--root", root]),
  );
  const rows = listed["records"] as { name: string; description?: string }[];
  assert.equal(rows.find(({ name }) => name === "rules")!.description, said);
  assert.equal(
    "description" in rows.find(({ name }) => name === "plain")!,
    false,
  );

  const show = await cli(["show", "@proposal.rules", "--root", root]);
  assert.match(
    show.stdout,
    new RegExp(
      `^proposal rules: ${said.replace(/\./g, "\\.")} \\(proposed\\)$`,
      "m",
    ),
  );
  const shown = json(
    await cli(["show", "@proposal.rules", "--json", "--root", root]),
  );
  assert.equal((shown["record"] as { description?: string }).description, said);
  const plain = await cli(["show", "@proposal.plain", "--root", root]);
  assert.match(plain.stdout, /^proposal plain: plain title \(proposed\)$/m);
});

test("RD4 lint asks every proposal for a description at any status; check stays valid", async (t) => {
  const root = await repo(t, {
    [rules]: proposal("rules", "proposed 2026-11-19", body, [
      `description ${said}`,
    ]),
    "wiki/proposals/2026-11-19-plain.md": proposal(
      "plain",
      "proposed 2026-11-19",
      body,
    ),
    "wiki/proposals/2026-11-19-done.md": proposal(
      "done",
      "accepted 2026-11-19",
      "Body.",
    ),
  });
  const result = await lint(root);
  const missing = result.findings.filter(
    ({ code }) => code === "RECORD_DESCRIPTION_MISSING",
  );
  assert.deepEqual(
    missing.map(({ file, line }) => [file, line]),
    [
      ["wiki/proposals/2026-11-19-done.md", 2],
      ["wiki/proposals/2026-11-19-plain.md", 2],
    ],
  );
  const strict = await cli(["lint", "--strict", "--root", root]);
  assert.equal(strict.status, 1, "a missing description fails --strict");
  assert.equal((await check(root)).status, 0);
});

test("RD5 edit --set description writes, replaces and refuses the bad", async (t) => {
  const root = await repo(t, {
    [rules]: proposal("rules", "proposed 2026-11-19", body, [
      "    draft 2026-11-18",
    ]),
  });
  const set = async (value: string, ...extra: string[]) =>
    cli([
      "edit",
      "@proposal.rules",
      "--set",
      `description=${value}`,
      ...extra,
      "--root",
      root,
    ]);

  const added = await set(said);
  assert.equal(added.status, 0, allOutput(added));
  assert.match(
    await read(root, rules),
    new RegExp(
      `^status proposed 2026-11-19\\n {4}draft 2026-11-18\\ndescription ${said.replace(/\./g, "\\.")}\\n---`,
      "m",
    ),
  );
  assert.equal((await check(root)).status, 0);

  const replaced = await set("Second wording.");
  assert.equal(replaced.status, 0, allOutput(replaced));
  const text = await read(root, rules);
  assert.equal(text.match(/^description /gm)!.length, 1);
  assert.match(text, /^description Second wording\.$/m);

  for (const bad of [[""], ["two\nlines"]]) {
    const refused = await set(bad[0]!);
    assert.notEqual(refused.status, 0, allOutput(refused));
  }
  const mixed = await set("Another.", "--status", "accepted");
  assert.equal(mixed.status, 2, allOutput(mixed));
  assert.match(await read(root, rules), /^description Second wording\.$/m);
});

test("RD6 list task and list proposal exit 0 on records that carry a description", async (t) => {
  const root = await repo(t, {
    [rules]: proposal("rules", "proposed 2026-11-19", body, [`description ${said}`]),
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
  });
  for (const args of [["list", "task"], ["list", "proposal"], ["list", "task", "--json"], ["list", "proposal", "--json"]]) {
    const result = await cli([...args, "--root", root]);
    assert.equal(result.status, 0, allOutput(result));
  }
});
