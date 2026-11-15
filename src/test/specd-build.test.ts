import assert from "node:assert/strict";
import test from "node:test";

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
