import assert from "node:assert/strict";
import test from "node:test";

import {
  WorkspaceDeltaMap,
  WorkspaceDeltaSet,
} from "../workspace-delta-map.js";

test("workspace delta map moves a deleted and re-added key to the end", () => {
  const source = new Map([
    ["first", 1],
    ["second", 2],
    ["third", 3],
  ]);
  const map = new WorkspaceDeltaMap(source);

  assert.equal(map.delete("first"), true);
  map.set("first", 4);

  assert.deepEqual(
    [...map],
    [
      ["second", 2],
      ["third", 3],
      ["first", 4],
    ],
  );
});

test("workspace delta set moves a deleted and re-added value to the end", () => {
  const source = new Set(["first", "second", "third"]);
  const set = new WorkspaceDeltaSet(source);

  assert.equal(set.delete("first"), true);
  set.add("first");

  assert.deepEqual([...set], ["second", "third", "first"]);
});
