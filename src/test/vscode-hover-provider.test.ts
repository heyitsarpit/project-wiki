import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { inject, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { createDefaultModule, createDefaultSharedModule } from "langium/lsp";

import {
  CodeSpecGeneratedModule,
  CodeSpecGeneratedSharedModule,
} from "../language/generated/module.js";
import { WorkflowDocumentAnalysisService } from "../vscode/document-analysis.js";
import { CodeSpecLSPModule } from "../vscode/lsp-module.js";

const taskStatusHelp = [
  "Task status values",
  "",
  "- `draft` — being prepared",
  "- `open` — not started, readiness depends on dependencies",
  "- `in_progress` — active",
  "- `review` — awaiting review",
  "- `done` — complete",
  "- `tombstone` — deleted but retained for references/cleanup",
].join("\n");

const taskPriorityHelp = [
  "Task priority (least to most urgent)",
  "",
  "`low` → `medium` → `high` → `max`",
].join("\n");

const specStatusHelp = [
  "Spec status values",
  "",
  "- `proposed` — under consideration",
  "- `accepted` — adopted/current",
  "- `superseded` — replaced by a newer spec",
].join("\n");

async function repository(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "workflow-vscode-hover-"));
  await mkdir(join(root, "specs"), { recursive: true });
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await mkdir(join(root, "workflow", "tasks", "RebuildWorkflow"), {
    recursive: true,
  });
  t.after(async () => rm(root, { recursive: true, force: true }));

  const origin = [
    "spec Origin",
    "status proposed",
    "basis inferred",
    "location tests",
    "requirements",
    "    R1 Local reference source",
    "        supersedes [@R2, @R999]",
    "    R2 Local spec target.",
    "        must Preserve the full local target content.",
    "derives_from [@spec.Target.R3]",
    "",
  ].join("\n");
  const target = [
    "spec Target",
    "status proposed",
    "basis inferred",
    "location tests",
    "requirements",
    "    R3 Qualified spec target.",
    "        must Preserve the full qualified target content.",
    "",
  ].join("\n");
  const phase = [
    "phase P1",
    "    title Reference hovers",
    "    tasks",
    "        T1",
    "            title Local and qualified task reference source",
    "            status open",
    "            priority medium",
    "            blocked_by [@T2]",
    "            parent [@task.RebuildWorkflow.T2]",
    "            derives_from [@plan.RebuildWorkflow.O1]",
    "        T2",
    "            title Task hover target.",
    "            status done",
    "            priority max",
    "            description Preserve the full task target content with a raw ``` marker.",
    "",
  ].join("\n");
  await Promise.all([
    writeFile(
      join(root, "workflow/spec.index"),
      "specs/Origin.spec\nspecs/Target.spec\n",
    ),
    writeFile(join(root, "specs", "Origin.spec"), origin),
    writeFile(join(root, "specs", "Target.spec"), target),
    writeFile(
      join(root, "workflow", "plans", "RebuildWorkflow.plan"),
      [
        "plan RebuildWorkflow",
        "    title Rebuild workflow",
        "    status active",
        "    goal",
        "        Keep workflow artifacts readable.",
        "    outcomes",
        "        O1 Stable plan target.",
        "            description Preserve the full plan target content.",
        "",
      ].join("\n"),
    ),
    writeFile(
      join(root, "workflow", "tasks", "RebuildWorkflow", "epic.task"),
      [
        "epic RebuildWorkflow",
        "    title Rebuild workflow",
        "    status active",
        "",
      ].join("\n"),
    ),
    writeFile(
      join(root, "workflow", "tasks", "RebuildWorkflow", "P1.task"),
      phase,
    ),
  ]);

  const shared = inject(
    createDefaultSharedModule({
      fileSystemProvider: NodeFileSystem.fileSystemProvider,
    }),
    CodeSpecGeneratedSharedModule,
  );
  const services = inject(
    createDefaultModule({ shared }),
    CodeSpecGeneratedModule,
    CodeSpecLSPModule,
  );
  shared.ServiceRegistry.register(services);
  return { root, shared, services, origin, phase };
}

function positionOf(source: string, value: string) {
  const lines = source.split(/\r?\n/);
  const line = lines.findIndex((candidate) => candidate.includes(value));
  assert.notEqual(line, -1, `${value} exists in the fixture`);
  return {
    line,
    character: lines[line]!.indexOf(value) + 1,
  };
}

function rangeFor(source: string, value: string) {
  const start = positionOf(source, value);
  start.character -= 1;
  return {
    start,
    end: { line: start.line, character: start.character + value.length },
  };
}

function hoverText(hover: { readonly contents: unknown } | undefined) {
  if (!hover) return undefined;
  const contents = hover.contents;
  if (typeof contents === "string") return contents;
  if (Array.isArray(contents))
    return contents
      .map((part) =>
        typeof part === "string" ? part : (part as { value?: string }).value,
      )
      .join("\n");
  return (contents as { value?: string }).value;
}

test("Extension Host repository fixture exposes local and qualified references to shared analysis", async () => {
  const path = "specs/z/Shared.spec";
  const source = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/vscode/input/repository/specs/z/Shared.spec",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const analysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/specs/z/Shared.spec",
    path,
    version: 1,
    source,
  });

  assert.ok(
    analysis.references.some(({ value }) => value === "@spec.AlphaSpec.R1"),
    "the qualified reference in the Extension Host fixture is admitted by DocumentAnalysis",
  );
  assert.ok(
    analysis.references.some(({ value }) => value === "@R2"),
    "the local reference in the Extension Host fixture is admitted by DocumentAnalysis",
  );

  const taskPath = "workflow/tasks/RebuildWorkflow/P1.task";
  const taskSource = await readFile(
    fileURLToPath(
      new URL(
        "../../test/fixtures/vscode/input/repository/workflow/tasks/RebuildWorkflow/P1.task",
        import.meta.url,
      ),
    ),
    "utf8",
  );
  const taskAnalysis = new WorkflowDocumentAnalysisService().analyze({
    uri: "file:///repo/workflow/tasks/RebuildWorkflow/P1.task",
    path: taskPath,
    version: 1,
    source: taskSource,
  });
  assert.ok(
    taskAnalysis.references.some(({ value }) => value === "@T1B"),
    "the bare local task hover locator is admitted by DocumentAnalysis",
  );
});

test("reference hovers resolve complete local and qualified spec, plan, and task content", async (t) => {
  const { root, shared, services, origin, phase } = await repository(t);

  async function hover(path: string, source: string, token: string) {
    const uri = pathToFileURL(join(root, path));
    const document = shared.workspace.LangiumDocumentFactory.fromString(
      source,
      URI.parse(uri.toString()),
    );
    const position = positionOf(source, token);
    const result = await services.lsp.HoverProvider?.getHoverContent(document, {
      textDocument: { uri: uri.toString() },
      position,
    });
    return result;
  }

  const cases = [
    {
      path: "specs/Origin.spec",
      source: origin,
      reference: "@R2",
      content: "R2 Local spec target.",
      additional: "Preserve the full local target content.",
      targetPath: "specs/Origin.spec",
      targetLine: 8,
    },
    {
      path: "specs/Origin.spec",
      source: origin,
      reference: "@spec.Target.R3",
      content: "R3 Qualified spec target.",
      additional: "Preserve the full qualified target content.",
      targetPath: "specs/Target.spec",
      targetLine: 6,
    },
    {
      path: "workflow/tasks/RebuildWorkflow/P1.task",
      source: phase,
      reference: "@plan.RebuildWorkflow.O1",
      content: "O1 Stable plan target.",
      additional: "Preserve the full plan target content.",
      targetPath: "workflow/plans/RebuildWorkflow.plan",
      targetLine: 7,
    },
    {
      path: "workflow/tasks/RebuildWorkflow/P1.task",
      source: phase,
      reference: "@T2",
      content: "title Task hover target.",
      additional: "Preserve the full task target content",
      targetPath: "workflow/tasks/RebuildWorkflow/P1.task",
      targetLine: 11,
    },
    {
      path: "workflow/tasks/RebuildWorkflow/P1.task",
      source: phase,
      reference: "@task.RebuildWorkflow.T2",
      content: "title Task hover target.",
      additional: "Preserve the full task target content",
      targetPath: "workflow/tasks/RebuildWorkflow/P1.task",
      targetLine: 11,
    },
  ];

  for (const item of cases) {
    const result = await hover(item.path, item.source, item.reference);
    const content = hoverText(result);
    assert.deepEqual(result?.range, rangeFor(item.source, item.reference));
    assert.ok(content);
    assert.ok(
      content.startsWith(`**${item.targetPath}:${item.targetLine}**\n\n`),
      `${item.reference} hover: ${content}`,
    );
    assert.ok(
      content.includes(
        item.reference === "@T2" ? "````code-spec\n" : "```code-spec\n",
      ),
    );
    assert.ok(content.includes(item.content));
    assert.ok(content.includes(item.additional));
    if (item.reference === "@T2") {
      assert.ok(content.includes("raw ``` marker"));
      assert.ok(content.endsWith("\n````"));
    }
  }

  const missing = await hover("specs/Origin.spec", origin, "@R999");
  assert.equal(missing, undefined);
});

test("enum hovers expose exact approved status and urgency help at value ranges", async (t) => {
  const { root, shared, services, origin, phase } = await repository(t);

  async function hover(path: string, source: string, value: string) {
    const uri = pathToFileURL(join(root, path));
    const document = shared.workspace.LangiumDocumentFactory.fromString(
      source,
      URI.parse(uri.toString()),
    );
    const position = positionOf(source, value);
    return services.lsp.HoverProvider?.getHoverContent(document, {
      textDocument: { uri: uri.toString() },
      position,
    });
  }

  const cases = [
    {
      path: "specs/Origin.spec",
      source: origin,
      value: "proposed",
      expected: specStatusHelp,
    },
    {
      path: "workflow/tasks/RebuildWorkflow/P1.task",
      source: phase,
      value: "open",
      expected: taskStatusHelp,
    },
    {
      path: "workflow/tasks/RebuildWorkflow/P1.task",
      source: phase,
      value: "medium",
      expected: taskPriorityHelp,
    },
  ];

  for (const item of cases) {
    const result = await hover(item.path, item.source, item.value);
    assert.deepEqual(result?.range, rangeFor(item.source, item.value));
    assert.equal(hoverText(result), item.expected);
  }
});

test("free-form plan and epic statuses explain their open-ended values", async (t) => {
  const { root, shared, services } = await repository(t);
  const cases = [
    {
      path: "workflow/plans/RebuildWorkflow.plan",
      source: [
        "plan RebuildWorkflow",
        "    title Rebuild workflow",
        "    status active",
        "    goal",
        "        Keep workflow artifacts readable.",
        "",
      ].join("\n"),
      label: "Plan",
    },
    {
      path: "workflow/tasks/RebuildWorkflow/epic.task",
      source: [
        "epic RebuildWorkflow",
        "    title Rebuild workflow",
        "    status active",
        "",
      ].join("\n"),
      label: "Epic",
    },
  ];
  const expectedConstraint =
    "Status is non-empty text. The model does not define a finite list of status values.";

  for (const item of cases) {
    const uri = pathToFileURL(join(root, item.path));
    const document = shared.workspace.LangiumDocumentFactory.fromString(
      item.source,
      URI.parse(uri.toString()),
    );
    for (const token of ["status", "active"]) {
      const result = await services.lsp.HoverProvider?.getHoverContent(
        document,
        {
          textDocument: { uri: uri.toString() },
          position: positionOf(item.source, token),
        },
      );
      const content = hoverText(result);
      assert.ok(content);
      assert.ok(content.includes(`${item.label} status`));
      assert.ok(content.includes(expectedConstraint));
      assert.ok(content.includes("Current value: `active`."));
      assert.deepEqual(result?.range, {
        start: { line: 2, character: 4 },
        end: { line: 2, character: 17 },
      });
    }
  }
});
