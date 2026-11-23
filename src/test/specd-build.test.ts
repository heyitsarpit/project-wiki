import assert from "node:assert/strict";
import test from "node:test";

import { frontmatterFields, parseMarkdownRecord } from "../markdown-records.js";
import { daemonIsCurrent, specdBuildId } from "../specd-build.js";

test("a daemon answers only when it reports this build's id", () => {
  assert.equal(daemonIsCurrent(specdBuildId), true);
  assert.equal(daemonIsCurrent("an-older-build"), false);
  assert.equal(
    daemonIsCurrent(undefined),
    false,
    "an older daemon reports none",
  );
  assert.equal(daemonIsCurrent(null), false);
});

test("the build id moves with the record language: a new frontmatter line needs a new id", () => {
  // Change both together: a daemon bundled before the change answers with the old rules and must be ignored.
  assert.deepEqual(
    { build: specdBuildId, fields: frontmatterFields.join(",") },
    {
      build: "2026-11-23.record-description",
      fields: "status,supersedes,description",
    },
  );
  assert.equal(daemonIsCurrent("2026-11-21.one-line-coverage-superseded-by"), false);
});

test("the parser accepts every declared frontmatter line and refuses any other", () => {
  const lines: Record<string, string> = {
    status: "status proposed 2026-11-19",
    supersedes: "supersedes @proposal.old",
    description: "description One line.",
  };
  for (const field of frontmatterFields) {
    const { findings } = parseMarkdownRecord(
      `---\nproposal x\n${lines[field]}\n---\n# T\n`,
    );
    assert.deepEqual(findings, [], field);
  }
  const { findings } = parseMarkdownRecord("---\nproposal x\nsummary Nope.\n---\n# T\n");
  assert.equal(findings[0]?.code, "MARKDOWN_FRONTMATTER");
});
