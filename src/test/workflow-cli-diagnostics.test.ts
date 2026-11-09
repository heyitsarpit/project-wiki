import assert from "node:assert/strict";
import test from "node:test";

import {
  diagnosticLines,
  formatDiagnostic,
  refusalText,
} from "../workflow-cli/diagnostics.js";

const dangling = {
  filePath: "a.task",
  line: 3,
  code: "UNRESOLVED_PROSE_REFERENCE",
  message: "Prose reference @T9 does not resolve.",
};

test("diagnostic lines print each diagnostic once", () => {
  assert.equal(
    diagnosticLines([dangling, { ...dangling }, { ...dangling, line: 4 }]),
    "a.task:3: UNRESOLVED_PROSE_REFERENCE: Prose reference @T9 does not resolve.\n" +
      "a.task:4: UNRESOLVED_PROSE_REFERENCE: Prose reference @T9 does not resolve.\n",
  );
});

test("a refusal leaves out a message that repeats a diagnostic", () => {
  assert.equal(
    refusalText(dangling.message, [dangling]),
    "a.task:3: UNRESOLVED_PROSE_REFERENCE: Prose reference @T9 does not resolve.\n",
  );
  assert.equal(refusalText("Refused.", []), "Refused.\n");
});

test("a named flag replaces the line, and a line without a file is left out", () => {
  assert.equal(
    formatDiagnostic({ ...dangling, field: "--text note" }),
    "a.task (--text note): UNRESOLVED_PROSE_REFERENCE: Prose reference @T9 does not resolve.",
  );
  assert.equal(
    formatDiagnostic({ ...dangling, filePath: "" }),
    "UNRESOLVED_PROSE_REFERENCE: Prose reference @T9 does not resolve.",
  );
});
