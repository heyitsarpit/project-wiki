import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { workflowSemanticTokenSpans } from "../vscode/semantic-tokens.js";

const fixtureRoot = fileURLToPath(
  new URL("../../test/fixtures/vscode/input/repository/", import.meta.url),
);

test("semantic tokens mark model declarations and valid qualified references", async () => {
  const specSource = await readFile(`${fixtureRoot}/specs/a/Shared.spec`, "utf8");
  const specWithReference = `${specSource}DERIVES_FROM [@plan.RebuildWorkflow.O1]\n`;
  const specTokens = workflowSemanticTokenSpans(specWithReference, "specs/a/Shared.spec");
  assert.ok(
    specTokens.some(
      (token) =>
        token.line === 17 &&
        token.character === 4 &&
        token.length === 2 &&
        token.type === "type" &&
        token.modifier === "declaration",
    ),
    "R1 is tokenized from the spec model declaration line",
  );
  assert.ok(
    specTokens.some(
      (token) => token.type === "variable" && token.modifier === "readonly" && token.length > 10,
    ),
    "the qualified reference is tokenized as a readonly semantic reference",
  );

  const planSource = await readFile(`${fixtureRoot}/workflow/plans/RebuildWorkflow.plan`, "utf8");
  const planTokens = workflowSemanticTokenSpans(planSource, "workflow/plans/RebuildWorkflow.plan");
  assert.ok(
    planTokens.some((token) => token.line === 6 && token.character === 8 && token.type === "type"),
    "O1 is tokenized from the plan object model",
  );

  const taskSource = await readFile(
    `${fixtureRoot}/workflow/tasks/RebuildWorkflow/P1.task`,
    "utf8",
  );
  const taskTokens = workflowSemanticTokenSpans(
    taskSource,
    "workflow/tasks/RebuildWorkflow/P1.task",
  );
  assert.ok(
    taskTokens.some(
      (token) =>
        token.line === 3 && token.character === 8 && token.length === 3 && token.type === "type",
    ),
    "T1A is tokenized from the phase task model",
  );
  assert.ok(
    taskTokens.some((token) => token.type === "variable" && token.modifier === "readonly"),
    "task provenance references receive semantic tokens",
  );
});
