import assert from "node:assert/strict";
import test from "node:test";

import {
  formatPhaseTasks,
  formatPlan,
  parsePhaseTasks,
  parsePlan,
} from "../workflow-artifacts.js";

const phasePath = "workflow/tasks/MD/P1.task";
const planPath = "workflow/plans/Markdown.plan";

const words = (from: number, to: number) =>
  Array.from(
    { length: to - from + 1 },
    (_, index) => `word${String(from + index).padStart(2, "0")}`,
  ).join(" ");

const longCode =
  "return 1; // a deliberately long code line that must never be wrapped even though it runs well past the print width";

const nestedBody = [
  "- A top bullet",
  "  - A nested bullet",
  "    - A third level bullet",
  "  - A nested bullet whose text runs on",
  "    to a continuation line under the item",
  "1. A numbered item",
  "   1. A nested numbered item",
  "   2. A second nested numbered item",
  "2. A second numbered item",
  "- A bullet with a fence inside it:",
  "",
  "  ```ts",
  "  function f() {",
  `      ${longCode}`,
  "  }",
  "  ```",
  "",
  "  A paragraph after the fence, still in the item.",
  "",
  "| Field | Value |",
  "| ----- | ----- |",
  `| a table row | ${words(1, 18)} |`,
  "",
  `### A heading ${words(1, 18)}`,
  "",
  "A line ending in two spaces  ",
  "breaks here.",
  `A long line with a backslash hard break ${words(1, 16)}\\`,
  "breaks here too.",
];

const wrappedBody = [words(1, 30), `- ${words(1, 30)}`, `  - ${words(1, 30)}`];

function greedyWrap(base: number, marker: string, hanging: string): string[] {
  const lines: string[] = [];
  let line = marker;
  for (const word of words(1, 30).split(" ")) {
    const empty = line === marker || line === hanging;
    const trailing = word === "word30" ? 0 : 1;
    if (!empty && base + line.length + 1 + word.length + trailing > 120) {
      lines.push(`${line} `);
      line = `${hanging}${word}`;
    } else line = empty ? `${line}${word}` : `${line} ${word}`;
  }
  return [...lines, line];
}

const wrappedExpected = (base: number) => [
  ...greedyWrap(base, "", ""),
  ...greedyWrap(base, "- ", "  "),
  ...greedyWrap(base, "  - ", "    "),
];

const indent = (spaces: number, lines: readonly string[]) =>
  lines.map((line) => (line ? `${" ".repeat(spaces)}${line}` : line));

function phase(description: readonly string[], taskText: readonly string[]) {
  return [
    "phase P1",
    "title Markdown",
    "description",
    ...indent(4, description),
    "tasks",
    "    T1",
    "        title       Keep Markdown",
    "        status      open",
    "        priority    high",
    "        description",
    ...indent(12, taskText),
    "",
  ].join("\n");
}

function plan(goal: readonly string[], outcome: readonly string[]) {
  return [
    "plan Markdown",
    "title   Markdown prose",
    "goal",
    ...indent(4, goal),
    "outcomes",
    "    O1  Nesting survives",
    ...indent(8, outcome),
    "",
  ].join("\n");
}

test("record prose keeps nested lists, fences, tables, headings and hard breaks", () => {
  const source = phase(nestedBody, nestedBody);
  assert.deepEqual(parsePhaseTasks(source, phasePath).diagnostics, []);
  assert.equal(formatPhaseTasks(source, phasePath), source);
  const model = parsePhaseTasks(source, phasePath).model;
  assert.equal(model.description, nestedBody.join("\n"));
  assert.equal(model.tasks[0]!.description, nestedBody.join("\n"));

  const planSource = plan(nestedBody, nestedBody);
  assert.deepEqual(parsePlan(planSource, planPath).diagnostics, []);
  assert.equal(formatPlan(planSource, planPath), planSource);
  const planModel = parsePlan(planSource, planPath).model;
  assert.equal(planModel.goal, nestedBody.join("\n"));
  assert.equal(planModel.outcomes[0]!.description, nestedBody.join("\n"));
});

test("record prose rewraps paragraphs and list items at 120 with a hanging indent", () => {
  assert.deepEqual(wrappedExpected(4).slice(0, 2), [
    `${words(1, 16)} `,
    words(17, 30),
  ]);
  const source = phase(wrappedBody, wrappedBody);
  const formatted = formatPhaseTasks(source, phasePath);
  assert.equal(formatted, phase(wrappedExpected(4), wrappedExpected(12)));
  assert.ok(formatted.split("\n").every((line) => line.length <= 120));
  assert.equal(formatPhaseTasks(formatted, phasePath), formatted);
  const model = parsePhaseTasks(formatted, phasePath).model;
  assert.equal(model.description, wrappedBody.join("\n"));
  assert.equal(model.tasks[0]!.description, wrappedBody.join("\n"));

  const planFormatted = formatPlan(plan(wrappedBody, wrappedBody), planPath);
  assert.equal(planFormatted, plan(wrappedExpected(4), wrappedExpected(8)));
  assert.equal(formatPlan(planFormatted, planPath), planFormatted);
});

test("record prose wrapping never starts a continuation with a block marker", () => {
  const text = `${words(1, 16)} abc - not a list ${words(17, 30)}`;
  const formatted = formatPhaseTasks(phase([text], [text]), phasePath);
  assert.equal(formatPhaseTasks(formatted, phasePath), formatted);
  assert.ok(
    formatted.split("\n").every((line) => !/^\s+- not a list/.test(line)),
  );
  assert.equal(parsePhaseTasks(formatted, phasePath).model.description, text);
});

test("record prose does not join a nested list item after a trailing space", () => {
  const body = ["- A parent item ", "  - A child item"];
  const trimmed = body.map((line) => line.trimEnd());
  const formatted = formatPhaseTasks(phase(body, body), phasePath);
  assert.equal(formatted, phase(trimmed, trimmed));
  assert.equal(
    parsePhaseTasks(formatted, phasePath).model.description,
    trimmed.join("\n"),
  );
});
