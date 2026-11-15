import assert from "node:assert/strict";
import test from "node:test";

import { formatPhaseTasks, parsePhaseTasks } from "../workflow-artifacts.js";

const path = "wiki/tasks/E/P1.task";

const phase = (body: string) =>
  [
    "phase P1",
    "title One",
    "tasks",
    "    T1",
    "        title     A",
    "        status    open",
    "        priority  high",
    "        description",
    body,
    "",
  ].join("\n");

const description = (body: string) =>
  parsePhaseTasks(phase(body), path).model.tasks[0]!.description;

const indent = "            ";

test("inside prose a newline is a space, with or without a trailing space", () => {
  assert.equal(
    description(`${indent}alpha beta\n${indent}gamma delta`),
    "alpha beta gamma delta",
  );
  assert.equal(
    description(`${indent}alpha beta \n${indent}gamma delta`),
    "alpha beta gamma delta",
    "an old trailing-space wrap reads the same",
  );
});

test("list items, paragraphs and fences keep their lines", () => {
  assert.equal(
    description(`${indent}- a\n${indent}- b\n${indent}tail`),
    "- a\n- b tail",
  );
  assert.equal(description(`${indent}one\n\n${indent}two`), "one\n\ntwo");
  assert.equal(
    description(`${indent}\`\`\`\n${indent}x\n${indent}y\n${indent}\`\`\``),
    "```\nx\ny\n```",
  );
});

test("a trailing backslash is a visible line break; two trailing spaces still read as one", () => {
  assert.equal(description(`${indent}alpha\\\n${indent}beta`), "alpha\\\nbeta");
  assert.equal(
    description(`${indent}alpha  \n${indent}beta`),
    "alpha\\\nbeta",
    "an old two-space break reads as the visible marker",
  );
});

test("format wraps with no trailing whitespace, keeps the words, and is stable", () => {
  const long = "alpha bravo charlie delta echo ".repeat(12).trim();
  const source = phase(`${indent}${long}\n\n${indent}second\\\n${indent}line`);
  const once = formatPhaseTasks(source, path);
  assert.ok(once.split("\n").every((line) => line.length <= 120));
  assert.ok(once.split("\n").every((line) => line === line.trimEnd()));
  assert.equal(formatPhaseTasks(once, path), once);
  assert.equal(
    parsePhaseTasks(once, path).model.tasks[0]!.description,
    `${long}\n\nsecond\\\nline`,
  );
});

test("format rewrites an old trailing-space wrap to the same words without it", () => {
  const old = phase(
    `${indent}${"alpha bravo charlie delta echo ".repeat(4)}\n${indent}${"foxtrot golf ".repeat(4)}\n${indent}tail`,
  );
  const before = parsePhaseTasks(old, path).model.tasks[0]!.description;
  const formatted = formatPhaseTasks(old, path);
  assert.ok(formatted.split("\n").every((line) => line === line.trimEnd()));
  assert.equal(
    parsePhaseTasks(formatted, path).model.tasks[0]!.description,
    before,
  );
  assert.equal(formatPhaseTasks(formatted, path), formatted);
});

test("a wrapped line never starts a list item or heading", () => {
  const text = `${"word ".repeat(23)}- not a bullet ${"word ".repeat(10)}# nor a heading 1. nor a number`;
  const formatted = formatPhaseTasks(phase(`${indent}${text}`), path);
  const lines = formatted.split("\n").slice(8);
  for (const line of lines.slice(1))
    assert.doesNotMatch(line.trim(), /^(?:[-*+]|\d+\.|#)(?:\s|$)/u);
  assert.equal(
    parsePhaseTasks(formatted, path).model.tasks[0]!.description,
    text,
  );
});
