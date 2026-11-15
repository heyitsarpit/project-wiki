import assert from "node:assert/strict";
import test from "node:test";

import { daemonIsCurrent, ownDaemonSource } from "../specd-build.js";

test("a daemon answers only when it runs this build's daemon module, not rebuilt since", () => {
  const own = ownDaemonSource(import.meta.url);
  assert.ok(own, "this build ships a daemon module");
  assert.equal(daemonIsCurrent({ ...own }, own), true);
  assert.equal(
    daemonIsCurrent({ ...own, mtimeMs: own.mtimeMs - 1 }, own),
    false,
    "rebuilt since the daemon started",
  );
  assert.equal(
    daemonIsCurrent(
      { path: "/elsewhere/dist/specd-server.js", mtimeMs: own.mtimeMs },
      own,
    ),
    false,
    "another install",
  );
  assert.equal(
    daemonIsCurrent(undefined, own),
    false,
    "an older daemon reports no source",
  );
  assert.equal(daemonIsCurrent(null, own), false);
  assert.equal(daemonIsCurrent({ ...own }, null), false);
});
