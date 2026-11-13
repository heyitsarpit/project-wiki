import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  runIncrementalParityTrace,
  seededParityRandom,
} from "./helpers/incremental-parity.js";

// Differential fuzz: random edit traces must leave the incremental daemon result equal to a full
// check after every step. Seeds are fixed so a failure replays exactly.
for (const seed of [1, 24_301, 12_648_430]) {
  test(`incremental workspace result matches a full check over a random edit trace (seed ${seed})`, async (t) => {
    const sandbox = await mkdtemp(join(tmpdir(), "spec-incremental-parity-"));
    t.after(() => rm(sandbox, { recursive: true, force: true }));
    const result = await runIncrementalParityTrace(
      seededParityRandom(seed),
      sandbox,
      { steps: 30 },
    );
    t.diagnostic(
      `${result.checks} checks, ${result.overlayChecks} overlay checks`,
    );
  });
}
