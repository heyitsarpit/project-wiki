import assert from "node:assert/strict";
import test from "node:test";

import { CoalescedJob } from "../vscode/coalesced-job.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("a burst of requests for one key costs one run and shares its result", async () => {
  const runs: string[] = [];
  const job = new CoalescedJob<number>({
    delayMs: 15,
    run: async (key) => {
      runs.push(key);
      return runs.length;
    },
  });
  const results = await Promise.all([
    job.request("a"),
    job.request("a"),
    job.request("a"),
  ]);
  assert.deepEqual(runs, ["a"]);
  assert.deepEqual(results, [1, 1, 1]);
});

test("each request restarts the delay, so a run waits for typing to settle", async () => {
  const runs: number[] = [];
  const job = new CoalescedJob<number>({
    delayMs: 30,
    run: async () => {
      runs.push(Date.now());
      return runs.length;
    },
  });
  const start = Date.now();
  const settled = [job.request("a")];
  await new Promise((done) => setTimeout(done, 10));
  settled.push(job.request("a"));
  await new Promise((done) => setTimeout(done, 10));
  settled.push(job.request("a"));
  await Promise.all(settled);
  assert.equal(runs.length, 1);
  assert.ok(runs[0]! - start >= 40, "run fired before the last request had settled");
});

test("a request made while a run is in flight joins the following run", async () => {
  const gates: ReturnType<typeof deferred<number>>[] = [];
  let calls = 0;
  const job = new CoalescedJob<number>({
    delayMs: 5,
    run: () => {
      calls += 1;
      const gate = deferred<number>();
      gates.push(gate);
      return gate.promise;
    },
  });
  const first = job.request("a");
  await new Promise((done) => setTimeout(done, 15));
  assert.equal(calls, 1);
  const second = job.request("a");
  gates[0]!.resolve(1);
  assert.equal(await first, 1);
  await new Promise((done) => setTimeout(done, 15));
  assert.equal(calls, 2);
  gates[1]!.resolve(2);
  assert.equal(await second, 2);
});

test("a failed run rejects only the requests that joined it, and later runs still work", async () => {
  let calls = 0;
  const job = new CoalescedJob<string>({
    delayMs: 5,
    run: async () => {
      calls += 1;
      if (calls === 1) throw new Error("daemon unavailable");
      return "ok";
    },
  });
  const failed = await Promise.allSettled([job.request("a"), job.request("a")]);
  assert.deepEqual(
    failed.map((item) => item.status),
    ["rejected", "rejected"],
  );
  assert.equal(await job.request("a"), "ok");
});

test("keys are independent", async () => {
  const seen: string[] = [];
  const job = new CoalescedJob<string>({
    delayMs: 5,
    run: async (key) => {
      seen.push(key);
      return key.toUpperCase();
    },
  });
  const [a, b] = await Promise.all([job.request("a"), job.request("b")]);
  assert.equal(a, "A");
  assert.equal(b, "B");
  assert.deepEqual(seen.sort(), ["a", "b"]);
});
