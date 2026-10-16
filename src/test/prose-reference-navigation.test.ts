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

const source = [
  "plan Hosts",
  "title Host integration",
  "goal",
  "    Persistence belongs to @plan.Artifacts.O1 and @plan.Artifacts.O2.",
  "    Skip `@plan.Artifacts.O1` and ``@plan.Artifacts.O2`` examples.",
  "    Skip \\@plan.Artifacts.O1 and email@plan.Artifacts.O1.",
  "    ```ts",
  "    const example = '@plan.Artifacts.O1';",
  "    ```",
  "outcomes",
  "    O1 Host integration remains supported.",
  "verification",
  "    V1 Cover @O1 and @plan.Artifacts.{O1,O2}.",
  "",
].join("\n");

test("Plan prose admits navigable references but excludes inline code, fences and escapes", () => {
  const a = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/workflow/plans/Hosts.plan",
    path: "workflow/plans/Hosts.plan",
    version: 1,
    source,
  });
  assert.deepEqual(a.diagnostics, []);
  assert.deepEqual(
    a.references.map(({ value, range }) => [value, range.start.line]),
    [
      ["@plan.Artifacts.O1", 3],
      ["@plan.Artifacts.O2", 3],
      ["@O1", 12],
      ["@plan.Artifacts.O1", 12],
      ["@plan.Artifacts.O2", 12],
    ],
  );
});

test("prose links resolve definition and hover without creating relationship edges", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "prose-navigation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target =
    "plan Artifacts\ntitle Artifacts\ngoal\n    Preserve stored data.\noutcomes\n    O1 Preserve persistence.\n    O2 Preserve capture.\n";
  for (const [path, text] of [
    ["workflow/plans/Hosts.plan", source],
    ["workflow/plans/Artifacts.plan", target],
    ["workflow/spec.index", ""],
  ]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  const checked = await checkRepositoryWithDiscovery(root);
  assert.equal(
    checked.result.ok,
    true,
    JSON.stringify(checked.result.diagnostics),
  );
  const service = new WorkflowDocumentAnalysisService();
  const origin = service.analyze({
    uri: pathToFileURL(join(root, "workflow/plans/Hosts.plan")).toString(),
    path: "workflow/plans/Hosts.plan",
    version: 1,
    source,
  });
  const ref = origin.references.find(
    ({ value }) => value === "@plan.Artifacts.O1",
  );
  assert.ok(ref);
  const definition = await resolveWorkflowDefinitionFromAnalysis(
    root,
    origin,
    ref.range.start,
    checked,
    service,
  );
  assert.equal(definition?.path, "workflow/plans/Artifacts.plan");
  const hover = await resolveWorkflowHoverFromAnalysis(
    root,
    origin,
    ref.range.start,
    checked,
    service,
  );
  assert.match(hover?.content ?? "", /Preserve persistence/);
});
