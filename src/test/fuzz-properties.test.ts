import assert from "node:assert/strict";
import test from "node:test";

import { runFuzzProfile } from "../fuzz.js";

test("routine seeded fuzz profile covers every currently implemented boundary", async () => {
  const result = await runFuzzProfile("routine");
  assert.deepEqual(result, {
    profile: "routine",
    seeds: 3,
    memoryCases: 576,
    temporaryCases: 72,
    totalCases: 648,
  });
});
