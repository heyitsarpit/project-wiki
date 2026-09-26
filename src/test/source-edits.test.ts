import assert from "node:assert/strict";
import test from "node:test";

import { applySourceEdits, sourceLineSpan } from "../source-edits.js";

test("source edits replace a line span and preserve surrounding CRLF bytes", () => {
  const source =
    "Intro text.\r\n```spec\r\nspec MarkdownSpec\r\nDERIVES_FROM [@task.Demo.T1]\r\n```\r\nSuffix text.\r\n";
  const span = sourceLineSpan(source, 4);
  assert.ok(span);

  const updated = applySourceEdits(source, [
    { ...span, replacement: "DERIVES_FROM [@task.Demo.T1A]" },
  ]);

  assert.equal(
    updated,
    "Intro text.\r\n```spec\r\nspec MarkdownSpec\r\nDERIVES_FROM [@task.Demo.T1A]\r\n```\r\nSuffix text.\r\n",
  );
});

test("source edits reject overlapping or out-of-range spans", () => {
  const source = "abcdef";
  assert.throws(
    () =>
      applySourceEdits(source, [
        { start: 1, end: 4, replacement: "x" },
        { start: 3, end: 5, replacement: "y" },
      ]),
    /overlap/,
  );
  assert.throws(
    () => applySourceEdits(source, [{ start: 4, end: 7, replacement: "x" }]),
    /outside source bounds/,
  );
});
