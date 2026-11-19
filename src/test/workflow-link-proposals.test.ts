import assert from "node:assert/strict";
import test from "node:test";

import { analyzeSpecArtifact, analyzeSpecDocument } from "../formatter.js";
import { parseDocument } from "../document.js";
import {
  analyzeEpicArtifact,
  analyzePhaseTasksArtifact,
  analyzePlanArtifact,
} from "../workflow-artifacts.js";
import type { RepositoryDiscovery } from "../repository.js";
import {
  buildWorkflowLinkProposal,
  type WorkflowLinkProposalContext,
  type WorkflowLinkProposalRequest,
} from "../workflow-link-proposals.js";

function fixtureContext(
  overrides: ReadonlyMap<string, string> = new Map(),
): WorkflowLinkProposalContext {
  const sources = new Map<string, string>([
    [
      "wiki/plans/Roadmap.plan",
      "plan Roadmap\n    title Roadmap\n    goal\n        Deliver the workflow.\n    outcomes\n        O1 Stable links\n    decisions\n        D1 Keep IDs stable\n    verification\n        V1 Verify provenance links\n",
    ],
    [
      "wiki/plans/OtherPlan.plan",
      "plan OtherPlan\n    title Other plan\n    goal\n        Retain a second reference target.\n    outcomes\n        O2 Retain evidence\n    decisions\n        D2 Keep order\n",
    ],
    [
      "wiki/tasks/Demo/epic.task",
      "epic Demo\n    title Demo\n    status active\n",
    ],
    [
      "wiki/tasks/Other/epic.task",
      "epic Other\n    title Other\n    status active\n",
    ],
    [
      "wiki/tasks/Demo/P1.task",
      "phase P1\n    title First phase\n    tasks\n        T1\n            title First\n            status open\n            priority high\n        T2\n            title Second\n            status open\n            priority medium\n",
    ],
    [
      "wiki/tasks/Demo/P2.task",
      "phase P2\n    title Second phase\n    tasks\n        T3\n            title Third\n            status open\n            priority low\n",
    ],
    [
      "wiki/tasks/Other/P1.task",
      "phase P1\n    title Other phase\n    tasks\n        T9\n            title Other task\n            status open\n            priority medium\n",
    ],
    [
      "wiki/specs/Trace.spec",
      "spec Trace\nstatus proposed\nbasis test fixture\nlocation tests\nderives_from [@plan.Roadmap.O1, @task.Demo.T1, @plan.OtherPlan.O2]\n",
    ],
  ]);
  for (const [path, source] of overrides) sources.set(path, source);

  const plans = [...sources]
    .filter(([path]) => path.endsWith(".plan"))
    .map(([path, source]) => {
      const analysis = analyzePlanArtifact(source, path);
      assert.deepEqual(analysis.diagnostics, [], `${path} fixture diagnostics`);
      return { path, model: analysis.model, diagnostics: [] };
    });
  const epics = [...sources]
    .filter(([path]) => path.endsWith("/epic.task"))
    .map(([path, source]) => {
      const analysis = analyzeEpicArtifact(source, path);
      assert.deepEqual(analysis.diagnostics, [], `${path} fixture diagnostics`);
      return { path, model: analysis.model, diagnostics: [] };
    });
  const phases = [...sources]
    .filter(
      ([path]) =>
        path.startsWith("wiki/tasks/") && !path.endsWith("/epic.task"),
    )
    .map(([path, source]) => {
      const analysis = analyzePhaseTasksArtifact(source, path);
      assert.deepEqual(analysis.diagnostics, [], `${path} fixture diagnostics`);
      return { path, model: analysis.model, diagnostics: [] };
    });
  const specs = [...sources]
    .filter(([path]) => path.endsWith(".spec"))
    .map(([path, source]) => {
      const analysis = analyzeSpecArtifact(source, { filePath: path });
      assert.deepEqual(analysis.diagnostics, [], `${path} fixture diagnostics`);
      return { path, model: analysis.model, diagnostics: [] };
    });

  const discovery: RepositoryDiscovery = {
    plans,
    epics,
    logs: [],
    phases,
    specs,
  };
  return { discovery, sources };
}

function fixtureContextWithMarkdownSpec(
  path: string,
  source: string,
): WorkflowLinkProposalContext {
  const context = fixtureContext();
  const analysis = analyzeSpecDocument(parseDocument(source, "markdown"), {
    filePath: path,
  });
  assert.deepEqual(analysis.diagnostics, [], `${path} fixture diagnostics`);
  return {
    sources: new Map(context.sources).set(path, source),
    discovery: {
      ...context.discovery,
      specs: [
        ...context.discovery.specs,
        { path, model: analysis.model, diagnostics: [] },
      ],
    },
  };
}

function request(
  kind: WorkflowLinkProposalRequest["kind"],
  source: WorkflowLinkProposalRequest["source"],
  target: WorkflowLinkProposalRequest["target"],
  operation: WorkflowLinkProposalRequest["operation"] = "add",
): WorkflowLinkProposalRequest {
  return { kind, source, target, operation };
}

function proposed(
  context: WorkflowLinkProposalContext,
  input: WorkflowLinkProposalRequest,
) {
  const result = buildWorkflowLinkProposal(context, input);
  assert.equal(result.kind, "proposed", JSON.stringify(result));
  if (result.kind !== "proposed") throw new Error("Expected a proposal.");
  assert.equal(result.changes.length, 1);
  return result.changes[0]!;
}

function refused(
  context: WorkflowLinkProposalContext,
  input: WorkflowLinkProposalRequest,
  code: string,
) {
  const result = buildWorkflowLinkProposal(context, input);
  assert.equal(result.kind, "refused", JSON.stringify(result));
  if (result.kind !== "refused") throw new Error("Expected a refusal.");
  assert.deepEqual(
    result.changes,
    [],
    "refusals must not expose partial changes",
  );
  assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === code));
}

test("link add and remove proposals cover all five closed kinds", () => {
  const cases: readonly {
    readonly kind: WorkflowLinkProposalRequest["kind"];
    readonly source: WorkflowLinkProposalRequest["source"];
    readonly target: WorkflowLinkProposalRequest["target"];
  }[] = [
    {
      kind: "parent",
      source: { kind: "task", epicId: "Demo", taskId: "T2" },
      target: { kind: "task", epicId: "Demo", taskId: "T1" },
    },
    {
      kind: "blocked-by",
      source: { kind: "epic", epicId: "Demo" },
      target: { kind: "task", epicId: "Other", taskId: "T9" },
    },
    {
      kind: "derives-from",
      source: { kind: "task", epicId: "Demo", taskId: "T2" },
      target: { kind: "plan", planId: "Roadmap", objectId: "D1" },
    },
    {
      kind: "satisfies",
      source: { kind: "task", epicId: "Demo", taskId: "T2" },
      target: { kind: "plan", planId: "Roadmap", objectId: "O1" },
    },
    {
      kind: "spec-trace",
      source: { kind: "spec", specId: "Trace" },
      target: { kind: "task", epicId: "Other", taskId: "T9" },
    },
  ];

  for (const item of cases) {
    const context = fixtureContext();
    const change = proposed(
      context,
      request(item.kind, item.source, item.target),
    );
    assert.ok(change.content?.includes("@"), `${item.kind} stores a reference`);
    const expectedPaths: Record<WorkflowLinkProposalRequest["kind"], string> = {
      parent: "wiki/tasks/Demo/P1.task",
      "blocked-by": "wiki/tasks/Demo/epic.task",
      "derives-from": "wiki/tasks/Demo/P1.task",
      satisfies: "wiki/tasks/Demo/P1.task",
      "spec-trace": "wiki/specs/Trace.spec",
    };
    assert.equal(change.path, expectedPaths[item.kind]);

    const afterAdd = fixtureContext(
      new Map(context.sources).set(change.path, change.content!),
    );
    const removed = buildWorkflowLinkProposal(
      afterAdd,
      request(item.kind, item.source, item.target, "remove"),
    );
    assert.equal(removed.kind, "proposed", `${item.kind} remove`);
  }
});

test("parent accepts cross-phase same-Epic links and rejects self, cross-Epic, cardinality, and cycles", () => {
  const crossPhase = fixtureContext();
  const change = proposed(
    crossPhase,
    request(
      "parent",
      { kind: "task", epicId: "Demo", taskId: "T3" },
      { kind: "task", epicId: "Demo", taskId: "T1" },
    ),
  );
  assert.equal(change.path, "wiki/tasks/Demo/P2.task");

  const baseline = fixtureContext();
  const phasePath = "wiki/tasks/Demo/P1.task";
  const siblingAlreadyLinked = fixtureContext(
    new Map(baseline.sources).set(
      phasePath,
      baseline.sources
        .get(phasePath)!
        .replace(
          "            priority high\n",
          "            priority high\n            parent [@task.Demo.T3]\n",
        ),
    ),
  );
  const secondTaskParent = proposed(
    siblingAlreadyLinked,
    request(
      "parent",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Demo", taskId: "T1" },
    ),
  );
  assert.match(secondTaskParent.content!, /@task\.Demo\.T3/);
  assert.match(secondTaskParent.content!, /@T1/);
  assert.doesNotMatch(secondTaskParent.content!, /@task\.Demo\.T1/);

  refused(
    fixtureContext(),
    request(
      "parent",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "task", epicId: "Demo", taskId: "T1" },
    ),
    "LINK_SELF_PARENT",
  );
  refused(
    fixtureContext(),
    request(
      "parent",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "task", epicId: "Other", taskId: "T9" },
    ),
    "LINK_PARENT_EPIC",
  );

  const hasParent = fixtureContext();
  const first = proposed(
    hasParent,
    request(
      "parent",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Demo", taskId: "T1" },
    ),
  );
  const withParent = fixtureContext(
    new Map(hasParent.sources).set(first.path, first.content!),
  );
  refused(
    withParent,
    request(
      "parent",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Demo", taskId: "T3" },
    ),
    "TASK_PARENT_CARDINALITY",
  );
  refused(
    withParent,
    request(
      "parent",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "task", epicId: "Demo", taskId: "T2" },
    ),
    "TASK_PARENT_CYCLE",
  );
});

test("same-file same-Epic parent proposals use a local task reference", () => {
  const change = proposed(
    fixtureContext(),
    request(
      "parent",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Demo", taskId: "T1" },
    ),
  );

  assert.ok(change.content?.includes("parent [@T1]"));
  assert.ok(!change.content?.includes("parent [@task.Demo.T1]"));
});

test("editing a task relationship preserves an existing local reference", () => {
  const path = "wiki/tasks/Demo/P1.task";
  const base = fixtureContext();
  const original = base.sources
    .get(path)!
    .replace(
      "            priority medium\n",
      "            priority medium\n            blocked_by [@T1]\n",
    );
  const context = fixtureContext(new Map([[path, original]]));
  const change = proposed(
    context,
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Other", taskId: "T9" },
    ),
  );

  assert.ok(change.content?.includes("blocked_by [@T1, @task.Other.T9]"));
  assert.ok(!change.content?.includes("@task.Demo.T1"));
});

test("editing a task relationship preserves trailing field whitespace", () => {
  const path = "wiki/tasks/Demo/P1.task";
  const base = fixtureContext();
  const original = base.sources
    .get(path)!
    .replace(
      "            priority medium\n",
      "            priority medium\n            blocked_by [@T1]   \n",
    );
  const context = fixtureContext(new Map([[path, original]]));
  const change = proposed(
    context,
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Other", taskId: "T9" },
    ),
  );

  assert.ok(change.content?.includes("blocked_by [@T1, @task.Other.T9]   \n"));
});

test("blocker links reject direct, transitive, and inherited Epic cycles", () => {
  refused(
    fixtureContext(),
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "task", epicId: "Demo", taskId: "T1" },
    ),
    "TASK_BLOCKER_CYCLE",
  );
  const baseline = fixtureContext();
  const phasePath = "wiki/tasks/Demo/P1.task";
  const withForwardBlocker = fixtureContext(
    new Map(baseline.sources).set(
      phasePath,
      baseline.sources
        .get(phasePath)!
        .replace(
          "            priority high\n",
          "            priority high\n            blocked_by [@task.Demo.T2]\n",
        ),
    ),
  );
  refused(
    withForwardBlocker,
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Demo", taskId: "T1" },
    ),
    "TASK_BLOCKER_CYCLE",
  );
  refused(
    fixtureContext(),
    request(
      "blocked-by",
      { kind: "epic", epicId: "Demo" },
      { kind: "task", epicId: "Demo", taskId: "T1" },
    ),
    "TASK_EFFECTIVE_BLOCKER_CYCLE",
  );
});

test("direction, missing-target, duplicate-add, and missing-remove refusals are empty", () => {
  const context = fixtureContext();
  refused(
    context,
    request(
      "satisfies",
      { kind: "epic", epicId: "Demo" },
      { kind: "plan", planId: "Roadmap", objectId: "O1" },
    ),
    "LINK_DIRECTION",
  );
  refused(
    context,
    request(
      "parent",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "plan", planId: "Roadmap" },
    ),
    "LINK_DIRECTION",
  );
  refused(
    context,
    request(
      "derives-from",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "plan", planId: "Missing" },
    ),
    "LINK_TARGET_NOT_FOUND",
  );
  refused(
    context,
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "Missing" },
      { kind: "task", epicId: "Other", taskId: "T9" },
    ),
    "LINK_SOURCE_NOT_FOUND",
  );
  refused(
    context,
    request(
      "satisfies",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "plan", planId: "Roadmap", objectId: "D1" },
    ),
    "LINK_SATISFIES_OUTCOME",
  );
  refused(
    context,
    request(
      "satisfies",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "plan", planId: "Roadmap" },
    ),
    "LINK_SATISFIES_OUTCOME_REQUIRED",
  );
  refused(
    context,
    request(
      "spec-trace",
      { kind: "spec", specId: "Trace" },
      { kind: "plan", planId: "Missing", objectId: "O1" },
    ),
    "LINK_TARGET_NOT_FOUND",
  );

  const link = request(
    "derives-from",
    { kind: "task", epicId: "Demo", taskId: "T1" },
    { kind: "plan", planId: "Roadmap", objectId: "D1" },
  );
  const added = proposed(context, link);
  const withLink = fixtureContext(
    new Map(context.sources).set(added.path, added.content!),
  );
  refused(withLink, link, "LINK_ALREADY_EXISTS");
  refused(
    withLink,
    {
      ...link,
      operation: "remove",
      target: { kind: "plan", planId: "OtherPlan", objectId: "D2" },
    },
    "LINK_NOT_FOUND",
  );
});

test("satisfies is only valid for an existing outcome object", () => {
  refused(
    fixtureContext(),
    request(
      "satisfies",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "plan", planId: "Roadmap", objectId: "D99" },
    ),
    "LINK_SATISFIES_OUTCOME",
  );
  refused(
    fixtureContext(),
    request(
      "satisfies",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "plan", planId: "Roadmap", objectId: "V1" },
    ),
    "LINK_SATISFIES_OUTCOME",
  );
});

test("derives-from and spec-trace can target Plan verification objects", () => {
  const context = fixtureContext();
  const taskLink = proposed(
    context,
    request(
      "derives-from",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "plan", planId: "Roadmap", objectId: "V1" },
    ),
  );
  assert.equal(taskLink.path, "wiki/tasks/Demo/P1.task");
  assert.match(taskLink.content!, /@plan\.Roadmap\.V1/);

  const specLink = proposed(
    context,
    request(
      "spec-trace",
      { kind: "spec", specId: "Trace" },
      { kind: "plan", planId: "Roadmap", objectId: "V1" },
    ),
  );
  assert.equal(specLink.path, "wiki/specs/Trace.spec");
  assert.match(specLink.content!, /@plan\.Roadmap\.V1/);
});

test("spec trace edits one mixed array while preserving other kinds and order", () => {
  const context = fixtureContext();
  const add = proposed(
    context,
    request(
      "spec-trace",
      { kind: "spec", specId: "Trace" },
      { kind: "task", epicId: "Other", taskId: "T9" },
    ),
  );
  const addedReferences = add.content!.match(/derives_from\s+(.+)/)?.[1];
  assert.equal(
    addedReferences,
    "[@plan.Roadmap.O1, @task.Demo.T1, @plan.OtherPlan.O2, @task.Other.T9]",
  );
  assert.equal((add.content!.match(/^derives_from\s+/gm) ?? []).length, 1);

  const afterAdd = fixtureContext(
    new Map(context.sources).set(add.path, add.content!),
  );
  const remove = proposed(
    afterAdd,
    request(
      "spec-trace",
      { kind: "spec", specId: "Trace" },
      { kind: "plan", planId: "Roadmap", objectId: "O1" },
      "remove",
    ),
  );
  assert.equal(
    remove.content!.match(/derives_from\s+(.+)/)?.[1],
    "[@task.Demo.T1, @plan.OtherPlan.O2, @task.Other.T9]",
  );

  const planTrace = proposed(
    fixtureContext(),
    request(
      "spec-trace",
      { kind: "spec", specId: "Trace" },
      { kind: "plan", planId: "Roadmap", objectId: "D1" },
    ),
  );
  const afterPlanTrace = fixtureContext(
    new Map(context.sources).set(planTrace.path, planTrace.content!),
  );
  assert.equal(
    buildWorkflowLinkProposal(
      afterPlanTrace,
      request(
        "spec-trace",
        { kind: "spec", specId: "Trace" },
        { kind: "plan", planId: "Roadmap", objectId: "D1" },
        "remove",
      ),
    ).kind,
    "proposed",
  );
});

test("task blockers and Epic derives-from support both documented source kinds", () => {
  for (const input of [
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Other", taskId: "T9" },
    ),
    request(
      "derives-from",
      { kind: "epic", epicId: "Other" },
      { kind: "plan", planId: "Roadmap", objectId: "D1" },
    ),
  ]) {
    const context = fixtureContext();
    const change = proposed(context, input);
    const next = fixtureContext(
      new Map(context.sources).set(change.path, change.content!),
    );
    assert.equal(
      buildWorkflowLinkProposal(next, { ...input, operation: "remove" }).kind,
      "proposed",
    );
  }
});

test("edits preserve CRLF and every untouched source byte", () => {
  const phasePath = "wiki/tasks/Demo/P1.task";
  const source = fixtureContext().sources.get(phasePath)!;
  const original = source
    .replace("            title First\n", "            title     First  \n")
    .replace(
      "            priority high\n",
      "            priority high\n            derives_from     [@plan.Roadmap.D1, @plan.OtherPlan.D2]\n",
    )
    .replaceAll("\n", "\r\n");
  const context = fixtureContext(new Map([[phasePath, original]]));

  const change = proposed(
    context,
    request(
      "derives-from",
      { kind: "task", epicId: "Demo", taskId: "T1" },
      { kind: "plan", planId: "Roadmap", objectId: "D1" },
      "remove",
    ),
  );

  const expected = original.replace(
    "            derives_from     [@plan.Roadmap.D1, @plan.OtherPlan.D2]\r\n",
    "            derives_from     [@plan.OtherPlan.D2]\r\n",
  );
  assert.equal(change.content, expected);
  assert.ok(change.content?.includes("\r\n"));
  assert.ok(change.content?.includes("            title     First  \r\n"));
});

test("add and remove preserve all members of a workflow brace group byte-for-byte", () => {
  const taskPath = "wiki/tasks/Demo/P1.task";
  const otherPath = "wiki/tasks/Other/P1.task";
  const base = fixtureContext();
  const taskSource = base.sources
    .get(taskPath)!
    .replace(
      "            priority medium\n",
      "            priority medium\n            blocked_by @task.Other.{T1A, T1B}\n",
    );
  const otherSource = `${base.sources.get(otherPath)!}        T1A\n            title First related task\n            status open\n            priority medium\n        T1B\n            title Second related task\n            status open\n            priority medium\n`;
  const context = fixtureContext(
    new Map([
      [taskPath, taskSource],
      [otherPath, otherSource],
    ]),
  );
  const add = proposed(
    context,
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Other", taskId: "T9" },
    ),
  );
  assert.ok(add.content?.includes("blocked_by @task.Other.{T1A, T1B, T9}\n"));
  const afterAdd = fixtureContext(
    new Map(context.sources).set(add.path, add.content!),
  );
  const remove = proposed(
    afterAdd,
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Other", taskId: "T9" },
      "remove",
    ),
  );
  assert.equal(remove.content, taskSource);
});

test("link edits keep brace groups nested in reference arrays", () => {
  const taskPath = "wiki/tasks/Demo/P1.task";
  const otherPath = "wiki/tasks/Other/P1.task";
  const base = fixtureContext();
  const taskSource = base.sources
    .get(taskPath)!
    .replace(
      "            priority medium\n",
      "            priority medium\n            blocked_by [@task.Demo.T1, @task.Other.{T1A, T1B}]\n",
    );
  const otherSource = `${base.sources.get(otherPath)!}        T1A\n            title First related task\n            status open\n            priority medium\n        T1B\n            title Second related task\n            status open\n            priority medium\n`;
  const context = fixtureContext(
    new Map([
      [taskPath, taskSource],
      [otherPath, otherSource],
    ]),
  );

  const add = proposed(
    context,
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Other", taskId: "T9" },
    ),
  );
  assert.ok(
    add.content?.includes(
      "blocked_by [@task.Demo.T1, @task.Other.{T1A, T1B, T9}]\n",
    ),
    add.content ?? "No proposal content.",
  );

  const afterAdd = fixtureContext(
    new Map(context.sources).set(add.path, add.content!),
  );
  const remove = proposed(
    afterAdd,
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Other", taskId: "T9" },
      "remove",
    ),
  );
  assert.equal(remove.content, taskSource);
});

test("new grouped references follow later authored references of the same kind", () => {
  const taskPath = "wiki/tasks/Demo/P1.task";
  const otherPath = "wiki/tasks/Other/P1.task";
  const base = fixtureContext();
  const taskSource = base.sources
    .get(taskPath)!
    .replace(
      "            priority medium\n",
      "            priority medium\n            blocked_by [@task.Other.{T1A, T1B}, @task.Other.T2]\n",
    );
  const otherSource = base.sources
    .get(otherPath)!
    .replace(
      "        T9\n",
      "        T1A\n            title First related task\n            status open\n            priority medium\n        T1B\n            title Second related task\n            status open\n            priority medium\n        T2\n            title Third related task\n            status open\n            priority medium\n        T9\n",
    );
  const context = fixtureContext(
    new Map([
      [taskPath, taskSource],
      [otherPath, otherSource],
    ]),
  );

  const add = proposed(
    context,
    request(
      "blocked-by",
      { kind: "task", epicId: "Demo", taskId: "T2" },
      { kind: "task", epicId: "Other", taskId: "T9" },
    ),
  );

  assert.ok(
    add.content?.includes(
      "blocked_by [@task.Other.{T1A, T1B}, @task.Other.T2, @task.Other.T9]\n",
    ),
    add.content ?? "No proposal content.",
  );
});

test("spec trace edits a fenced Markdown Spec through document analysis", () => {
  const path = "wiki/specs/Guideline.md";
  const original = [
    "# User guide",
    "",
    "Keep this prose byte-identical.",
    "```spec",
    "spec Guideline",
    "status proposed",
    "basis editor fixture",
    "location docs",
    "derives_from [@plan.Roadmap.O1, @task.Demo.T1]",
    "```",
    "",
    "Trailing prose stays untouched.",
    "",
  ].join("\r\n");
  const context = fixtureContextWithMarkdownSpec(path, original);
  const change = proposed(
    context,
    request(
      "spec-trace",
      { kind: "spec", specId: "Guideline" },
      { kind: "task", epicId: "Other", taskId: "T9" },
    ),
  );

  assert.equal(change.path, path);
  assert.equal(
    change.content,
    original.replace(
      "derives_from [@plan.Roadmap.O1, @task.Demo.T1]\r\n",
      "derives_from [@plan.Roadmap.O1, @task.Demo.T1, @task.Other.T9]\r\n",
    ),
  );
});

test("link add and remove rewrite multi-line relationship lists", () => {
  const phasePath = "wiki/tasks/Demo/P1.task";
  const cases: readonly {
    readonly field: string;
    readonly kind: WorkflowLinkProposalRequest["kind"];
    readonly items: readonly string[];
    readonly added: WorkflowLinkProposalRequest["target"];
    readonly addedText: string;
  }[] = [
    {
      field: "blocked_by",
      kind: "blocked-by",
      items: ["@task.Demo.T3", "@task.Other.T9"],
      added: { kind: "task", epicId: "Demo", taskId: "T2" },
      addedText: "@T2",
    },
    {
      field: "derives_from",
      kind: "derives-from",
      items: ["@plan.Roadmap.D1", "@plan.OtherPlan.D2"],
      added: { kind: "plan", planId: "Roadmap", objectId: "V1" },
      addedText: "@plan.Roadmap.V1",
    },
    {
      field: "satisfies",
      kind: "satisfies",
      items: ["@plan.Roadmap.O1"],
      added: { kind: "plan", planId: "OtherPlan", objectId: "O2" },
      addedText: "@plan.OtherPlan.O2",
    },
  ];
  for (const item of cases) {
    const base = fixtureContext();
    const list = `            ${item.field.padEnd(13)}[\n${item.items
      .map((value) => `${" ".repeat(25)}${value}`)
      .join(",\n")}\n${" ".repeat(25)}]\n`;
    const edited = base.sources
      .get(phasePath)!
      .replace(
        "            priority high\n",
        `            priority high\n${list}`,
      );
    const context = fixtureContext(
      new Map(base.sources).set(phasePath, edited),
    );
    const source = { kind: "task", epicId: "Demo", taskId: "T1" } as const;
    const change = proposed(context, request(item.kind, source, item.added));
    assert.ok(change.content!.includes(item.addedText), item.field);
    for (const value of item.items)
      assert.ok(
        change.content!.includes(value),
        `${item.field} keeps ${value}`,
      );
    const after = fixtureContext(
      new Map(context.sources).set(change.path, change.content!),
    );
    const removed = buildWorkflowLinkProposal(
      after,
      request(item.kind, source, item.added, "remove"),
    );
    assert.equal(removed.kind, "proposed", `${item.field} remove`);
  }
});

test("link add and remove rewrite multi-line Epic relationship lists", () => {
  const epicPath = "wiki/tasks/Demo/epic.task";
  const pad = " ".repeat(17);
  const context = fixtureContext(
    new Map([
      [
        "wiki/tasks/Other/P1.task",
        "phase P1\n    title Other phase\n    tasks\n        T8\n            title Eight\n            status open\n            priority low\n        T9\n            title Other task\n            status open\n            priority medium\n",
      ],
      [
        epicPath,
        `epic Demo\n    title Demo\n    status active\n    blocked_by   [\n${pad}@task.Other.T9\n${pad}]\n`,
      ],
    ]),
  );
  const source = { kind: "epic", epicId: "Demo" } as const;
  const target = { kind: "task", epicId: "Other", taskId: "T8" } as const;
  const change = proposed(context, request("blocked-by", source, target));
  assert.match(change.content!, /@task\.Other\.T9/);
  assert.match(change.content!, /@task\.Other\.T8/);
  const other = { kind: "task", epicId: "Other", taskId: "T9" } as const;
  const removed = proposed(
    context,
    request("blocked-by", source, other, "remove"),
  );
  assert.doesNotMatch(removed.content!, /T9|\]/);
});
