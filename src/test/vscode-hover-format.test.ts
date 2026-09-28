import assert from "node:assert/strict";
import test from "node:test";

import { formatDefinitionHover } from "../vscode/hover-format.js";
import { markdownCodeSpan } from "../vscode/hover-values.js";

test("source hover includes its declaration path and line with a safe language fence", () => {
  const contents =
    "T1\n            ```ts\n            const value = 1;\n            ```";
  const markdown = formatDefinitionHover(
    "workflow/tasks/Example/P1.task",
    5,
    contents,
  );

  assert.ok(markdown.startsWith("**workflow/tasks/Example/P1.task:5**\n\n"));
  assert.ok(markdown.includes("````code-spec\n"));
  assert.ok(markdown.includes(contents));
  assert.ok(markdown.endsWith("\n````"));
});

test("free-form status values use an inline code delimiter longer than embedded runs", () => {
  assert.equal(markdownCodeSpan("active`candidate"), "``active`candidate``");
  assert.equal(markdownCodeSpan(" leading "), "`  leading  `");
});
