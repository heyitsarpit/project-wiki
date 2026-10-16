import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { checkRepositoryWithDiscovery } from "../checked-repository.js";
import { WorkflowDocumentAnalysisService } from "../vscode/document-analysis.js";
import {
  resolveWorkflowDefinitionFromAnalysis,
  resolveWorkflowHoverFromAnalysis,
} from "../vscode/definition.js";

test("editor resolves Verification definitions and hover in a nested Plan", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nested-plan-editor-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const planPath = "workflow/plans/project-1/phase two/Roadmap.plan";
  const planSource = [
    "plan Roadmap",
    "title Nested roadmap",
    "goal",
    "    Preserve editor navigation through nested folders.",
    "verification",
    "    V1 Navigate to the nested Plan's Verification target.",
    "",
  ].join("\n");
  const epicPath = "workflow/tasks/Build/epic.task";
  const epicSource = [
    "epic Build",
    "title Build",
    "status active",
    "derives_from [@plan.Roadmap.V1]",
    "",
  ].join("\n");
  for (const [path, source] of [
    [planPath, planSource],
    [epicPath, epicSource],
    ["workflow/spec.index", ""],
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  const checked = await checkRepositoryWithDiscovery(root);
  assert.equal(
    checked.result.ok,
    true,
    JSON.stringify(checked.result.diagnostics),
  );
  const analyses = new WorkflowDocumentAnalysisService();
  const plan = analyses.analyze({
    uri: pathToFileURL(join(root, planPath)).toString(),
    path: planPath,
    version: 1,
    source: planSource,
  });
  assert.deepEqual(plan.diagnostics, []);
  assert.ok(plan.declarations.some(({ id }) => id === "V1"));
  const origin = analyses.analyze({
    uri: pathToFileURL(join(root, epicPath)).toString(),
    path: epicPath,
    version: 1,
    source: epicSource,
  });
  const reference = origin.references.find(
    ({ value }) => value === "@plan.Roadmap.V1",
  );
  assert.ok(reference);
  const definition = await resolveWorkflowDefinitionFromAnalysis(
    root,
    origin,
    reference.range.start,
    checked,
    analyses,
  );
  assert.equal(definition?.path, planPath);
  const hover = await resolveWorkflowHoverFromAnalysis(
    root,
    origin,
    reference.range.start,
    checked,
    analyses,
  );
  assert.equal(hover?.definition.path, planPath);
  assert.match(hover?.content ?? "", /Navigate to the nested Plan/);
});
