import assert from "node:assert/strict";
import test from "node:test";

import {
  formatMarkdownTables,
  markdownTableRows,
} from "../markdown-table-formatter.js";

test("Markdown tables align cells and retain separator alignment", () => {
  const source = ["| A | Longer |", "| :--- | ---: |", "| x | y |", ""].join(
    "\n",
  );
  const formatted = [
    "| A    | Longer |",
    "| :--- | -----: |",
    "| x    | y      |",
    "",
  ].join("\n");

  assert.equal(formatMarkdownTables(source), formatted);
  assert.equal(formatMarkdownTables(formatted), formatted);
});

test("centered table columns keep both separator colons", () => {
  const source = ["| A | Center |", "| --- | :---: |", "| x | value |"].join(
    "\n",
  );

  assert.equal(
    formatMarkdownTables(source),
    ["| A   | Center |", "| --- | :----: |", "| x   | value  |"].join("\n"),
  );
});

test("escaped pipes and inline code pipes remain inside their cells", () => {
  const source = [
    "| Text | Code |",
    "| --- | --- |",
    String.raw`| left \| right | ` + "`a|b`" + " |",
  ].join("\n");
  const formatted = formatMarkdownTables(source);

  assert.equal(markdownTableRows(source).length, 3);
  assert.ok(formatted.includes(String.raw`left \| right`));
  assert.match(formatted, /`a\|b`/);
  assert.equal(markdownTableRows(formatted).length, 3);
});

test("fenced and indented code blocks and non-table Markdown stay unchanged", () => {
  const source = [
    "A paragraph with | a pipe.",
    "",
    "```markdown",
    "| A | Longer |",
    "| --- | --- |",
    "| x | y |",
    "```",
    "",
    "    | A | Longer |",
    "    | --- | --- |",
    "    | x | y |",
    "",
    "| A | Longer |",
    "| --- | --- |",
    "| x | y |",
  ].join("\n");
  const formatted = formatMarkdownTables(source);

  assert.ok(
    formatted.startsWith(source.slice(0, source.indexOf("| A | Longer |"))),
  );
  assert.ok(
    formatted.includes(
      "```markdown\n| A | Longer |\n| --- | --- |\n| x | y |\n```",
    ),
  );
  assert.ok(
    formatted.includes("    | A | Longer |\n    | --- | --- |\n    | x | y |"),
  );
  assert.ok(
    formatted.endsWith("| A   | Longer |\n| --- | ------ |\n| x   | y      |"),
  );
});
