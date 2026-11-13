import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { parsePlan } from "../workflow-artifacts.js";
import { discoverRepository } from "../repository-discovery.js";
import { validateRepositoryIdentities } from "../repository-graph.js";

const source =
  "plan Example\n    title Example\n    goal\n        Support nested plans.\n";

test("flat and nested Plan paths retain the filename identity", () => {
  for (const path of [
    "wiki/plans/Example.plan",
    "wiki/plans/project-1/deeper/Example.plan",
    "wiki/plans/Project 1/release.v2/Example.plan",
  ]) {
    const result = parsePlan(source, path);
    assert.deepEqual(result.diagnostics, [], path);
    assert.equal(result.model.id, "Example");
    assert.equal(result.model.filePath, path);
  }
  const mismatch = parsePlan(source, "wiki/plans/project-1/Other.plan");
  assert.deepEqual(
    mismatch.diagnostics.map(({ code }) => code),
    ["PLAN_ID_PATH_MISMATCH"],
  );
});

test("Plan paths reject noncanonical paths and undiscoverable folders", () => {
  for (const path of [
    "/wiki/plans/Example.plan",
    "C:/wiki/plans/Example.plan",
    "wiki/plans/../Example.plan",
    "wiki/plans/./Example.plan",
    "wiki/plans//Example.plan",
    "wiki/plans/project\\nested/Example.plan",
    "wiki/plans/.git/Example.plan",
    "wiki/plans/node_modules/Example.plan",
    "wiki/plans/dist/Example.plan",
    "wiki/plans/.agents/skills/Example.plan",
    "wiki/plans/.claude/skills/Example.plan",
    "wiki/plans/.cursor/skills/Example.plan",
    "wiki/plans/.github/skills/Example.plan",
    "wiki/plans/nested/123.plan",
    "wiki/plans/nested/Example.plan/",
  ]) {
    assert.ok(
      parsePlan(source, path).diagnostics.some(
        ({ code }) => code === "PLAN_PATH",
      ),
      path,
    );
  }
});

test("discovery finds nested Plans and enforces global IDs across folders", async () => {
  const root = await mkdtemp(join(tmpdir(), "workflow-nested-plan-paths-"));
  try {
    const paths = [
      "wiki/plans/Example.plan",
      "wiki/plans/project-1/deeper/Example.plan",
    ];
    for (const path of paths) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    }
    const discovery = await discoverRepository(root);
    assert.deepEqual(discovery.plans.map(({ path }) => path).sort(), paths);
    assert.deepEqual(
      discovery.plans.flatMap(({ diagnostics }) => diagnostics),
      [],
    );
    assert.deepEqual(
      validateRepositoryIdentities(discovery).map(({ code }) => code),
      ["DUPLICATE_PLAN_ID"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
