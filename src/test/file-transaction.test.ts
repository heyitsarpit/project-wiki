import assert from "node:assert/strict";
import {
  chmod,
  lstat,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  applyFileTransaction,
  FileTransactionPreflightError,
} from "../file-transaction.js";
import {
  assertRepositorySourceSnapshot,
  captureRepositorySourceSnapshot,
} from "../repository.js";

test("preflights the whole set and rolls back caught install failures; crashes are not atomic", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-transaction-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "original a");
  await writeFile(join(root, "b.txt"), "original b");

  await assert.rejects(
    applyFileTransaction(root, [
      { path: "a.txt", expected: "original a", content: "changed a" },
      { path: "b.txt", expected: "stale b", content: "changed b" },
    ]),
    /File changed after preflight: b\.txt/,
  );
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "original a");
  assert.equal(await readFile(join(root, "b.txt"), "utf8"), "original b");

  let linkCalls = 0;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "a.txt", expected: "original a", content: "changed a" },
        { path: "b.txt", expected: "original b", content: "changed b" },
      ],
      {
        linkFile: async (from, to) => {
          linkCalls += 1;
          if (linkCalls === 2)
            throw new Error("injected commit install failure");
          await link(from, to);
        },
      },
    ),
    /injected commit install failure/,
  );

  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "original a");
  assert.equal(await readFile(join(root, "b.txt"), "utf8"), "original b");
  assert.deepEqual((await readdir(root)).sort(), ["a.txt", "b.txt"]);
});

test("treats an equal-content change as a no-op without staging or probing", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-transaction-no-op-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const targetPath = join(root, "unchanged.txt");
  await writeFile(targetPath, "same content");
  const before = await lstat(targetPath);

  const result = await applyFileTransaction(
    root,
    [
      {
        path: "unchanged.txt",
        expected: "same content",
        content: "same content",
      },
    ],
    {
      linkFile: async () => {
        throw new Error("no-op transaction must not install a stage");
      },
      probeHardLinkSupport: async () => {
        throw new Error("no-op transaction must not probe hard links");
      },
    },
  );

  const after = await lstat(targetPath);
  assert.deepEqual(result, {
    preview: [],
    written: false,
    cleanupWarnings: [],
  });
  assert.equal(after.ino, before.ino);
  assert.equal(after.mode & 0o777, before.mode & 0o777);
  assert.deepEqual(await readdir(root), ["unchanged.txt"]);
});

test("rechecks an equal-content target after installing other transaction files", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-transaction-no-op-race-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const noOpPath = join(root, "a-noop.txt");
  const updatePath = join(root, "b-update.txt");
  await writeFile(noOpPath, "expected no-op");
  await writeFile(updatePath, "original update");

  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "a-noop.txt",
          expected: "expected no-op",
          content: "expected no-op",
        },
        {
          path: "b-update.txt",
          expected: "original update",
          content: "committed update",
        },
      ],
      {
        linkFile: async (from, to) => {
          await link(from, to);
          if (from.endsWith(".tmp")) await writeFile(noOpPath, "external edit");
        },
      },
    ),
    /File changed after preflight: a-noop\.txt/,
  );

  assert.equal(await readFile(noOpPath, "utf8"), "external edit");
  assert.equal(await readFile(updatePath, "utf8"), "original update");
  assert.deepEqual((await readdir(root)).sort(), [
    "a-noop.txt",
    "b-update.txt",
  ]);
});

test("dry-runs mixed file changes without touching repository state", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-transaction-dry-run-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "update.txt"), "before update");
  await writeFile(join(root, "delete.txt"), "before delete");

  const result = await applyFileTransaction(
    root,
    [
      {
        path: "update.txt",
        expected: "before update",
        content: "after update",
      },
      { path: "new.txt", expected: null, content: "new file" },
      { path: "delete.txt", expected: "before delete", content: null },
    ],
    {
      dryRun: true,
      renameFile: async () => {
        throw new Error("dry-run must not move originals");
      },
      linkFile: async () => {
        throw new Error("dry-run must not install stages");
      },
      probeHardLinkSupport: async () => {
        throw new Error("dry-run must not probe hard links");
      },
      removeBackup: async () => {
        throw new Error("dry-run must not remove backups");
      },
    },
  );

  assert.deepEqual(result, {
    preview: [
      {
        path: "delete.txt",
        action: "delete",
        before: "before delete",
        after: null,
      },
      { path: "new.txt", action: "create", before: null, after: "new file" },
      {
        path: "update.txt",
        action: "update",
        before: "before update",
        after: "after update",
      },
    ],
    written: false,
    cleanupWarnings: [],
  });
  assert.deepEqual(await readdir(root), ["delete.txt", "update.txt"]);
  assert.equal(
    await readFile(join(root, "delete.txt"), "utf8"),
    "before delete",
  );
  assert.equal(
    await readFile(join(root, "update.txt"), "utf8"),
    "before update",
  );
});

test("dry-run rechecks targets under explicitly requested missing parents", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-dry-run-new-parent-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow/tasks"), { recursive: true });

  let snapshotChecks = 0;
  const result = await applyFileTransaction(
    root,
    [
      {
        path: "workflow/tasks/NewEpic/P1.task",
        expected: null,
        content: "phase P1\n",
      },
    ],
    {
      dryRun: true,
      createDirectories: ["workflow/tasks/NewEpic"],
      assertReadSnapshot: async () => {
        snapshotChecks += 1;
      },
    },
  );

  assert.equal(result.written, false);
  assert.deepEqual(
    result.preview.map(({ action }) => action),
    ["create"],
  );
  assert.equal(snapshotChecks, 1);
  await assert.rejects(lstat(join(root, "workflow/tasks/NewEpic")), {
    code: "ENOENT",
  });
});

test("dry-run rejects a requested parent created after preflight", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-dry-run-parent-race-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow/tasks"), { recursive: true });
  const requestedParent = join(root, "workflow/tasks/NewEpic");

  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/NewEpic/P1.task",
          expected: null,
          content: "phase P1\n",
        },
      ],
      {
        dryRun: true,
        createDirectories: ["workflow/tasks/NewEpic"],
        assertReadSnapshot: async () => {
          await mkdir(requestedParent);
          await writeFile(
            join(requestedParent, "external.txt"),
            "competing writer\n",
          );
        },
      },
    ),
    /Transaction directory must be absent before creation: workflow\/tasks\/NewEpic/,
  );

  assert.equal(
    await readFile(join(requestedParent, "external.txt"), "utf8"),
    "competing writer\n",
  );
  await assert.rejects(lstat(join(requestedParent, "P1.task")), {
    code: "ENOENT",
  });
  assert.deepEqual((await readdir(requestedParent)).sort(), ["external.txt"]);
});

test("returns a no-write result for an empty change set", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-transaction-empty-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "kept.txt"), "unchanged");

  const result = await applyFileTransaction(root, [], {
    linkFile: async () => {
      throw new Error("empty transaction must not install stages");
    },
    probeHardLinkSupport: async () => {
      throw new Error("empty transaction must not probe hard links");
    },
  });

  assert.deepEqual(result, {
    preview: [],
    written: false,
    cleanupWarnings: [],
  });
  assert.deepEqual(await readdir(root), ["kept.txt"]);
  assert.equal(await readFile(join(root, "kept.txt"), "utf8"), "unchanged");
});

test("seeded transaction faults leave the no-op target alone and roll back changed targets", async (t) => {
  for (const seed of [1, 24301, 12648430]) {
    for (const caseIndex of [0, 1, 2, 3]) {
      await t.test(`seed ${seed}, case ${caseIndex}`, async (t) => {
        const root = await mkdtemp(
          join(tmpdir(), "workflow-file-transaction-fuzz-"),
        );
        t.after(async () => rm(root, { recursive: true, force: true }));
        const suffix = `${seed}-${caseIndex}`;
        const paths = [
          "a-noop.txt",
          "b-one.txt",
          "c-two.txt",
          "d-three.txt",
        ] as const;
        const before = new Map<string, string>([
          [paths[0], `same content ${suffix}`],
          [paths[1], `before one ${suffix}`],
          [paths[2], `before two ${suffix}`],
          [paths[3], `before three ${suffix}`],
        ]);
        for (const [path, content] of before)
          await writeFile(join(root, path), content);
        const noOpBefore = await lstat(join(root, paths[0]));
        const changedPaths = paths.slice(1);
        const changes = [
          {
            path: paths[0],
            expected: before.get(paths[0])!,
            content: before.get(paths[0])!,
          },
          ...changedPaths.map((path) => ({
            path,
            expected: before.get(path)!,
            content: `after ${path} ${suffix}`,
          })),
        ];
        const rotation = (seed + caseIndex) % changes.length;
        const inputOrder = [
          ...changes.slice(rotation),
          ...changes.slice(0, rotation),
        ];
        const failOnInstall = (caseIndex % changedPaths.length) + 1;
        let installCount = 0;
        let failedTarget: string | undefined;

        await assert.rejects(
          applyFileTransaction(root, inputOrder, {
            linkFile: async (from, to) => {
              if (from.endsWith(".tmp")) {
                installCount += 1;
                if (installCount === failOnInstall) {
                  failedTarget = to;
                  throw new Error(
                    `injected transaction-fault seed=${seed} case=${caseIndex}`,
                  );
                }
              }
              await link(from, to);
            },
          }),
          new RegExp(
            `injected transaction-fault seed=${seed} case=${caseIndex}`,
          ),
        );

        assert.equal(
          failedTarget,
          join(root, changedPaths[failOnInstall - 1]!),
          `transaction-fault seed=${seed} case=${caseIndex}`,
        );
        for (const [path, content] of before) {
          assert.equal(await readFile(join(root, path), "utf8"), content);
        }
        assert.equal((await lstat(join(root, paths[0]))).ino, noOpBefore.ino);
        assert.deepEqual((await readdir(root)).sort(), [...paths].sort());
      });
    }
  }
});

test("surfaces an aggregate error when rollback itself fails", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-rollback-error-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "original a");
  await writeFile(join(root, "b.txt"), "original b");

  let linkCalls = 0;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "a.txt", expected: "original a", content: "changed a" },
        { path: "b.txt", expected: "original b", content: "changed b" },
      ],
      {
        linkFile: async (from, to) => {
          linkCalls += 1;
          if (linkCalls === 2 || linkCalls === 4) {
            throw new Error("injected install or restore failure");
          }
          await link(from, to);
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /rollback was incomplete/);
      return true;
    },
  );

  assert.equal(await readFile(join(root, "b.txt"), "utf8"), "original b");
  assert.equal(
    (await readdir(root)).some((path) => path.endsWith(".bak")),
    true,
  );
});

test("reports backup cleanup errors after marking the file set committed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-cleanup-error-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "original a");

  const result = await applyFileTransaction(
    root,
    [{ path: "a.txt", expected: "original a", content: "committed a" }],
    {
      removeBackup: async () => {
        throw new Error("injected backup cleanup failure");
      },
    },
  );

  assert.equal(result.written, true);
  assert.equal(result.cleanupWarnings.length, 1);
  assert.match(
    result.cleanupWarnings[0]!,
    /Committed a\.txt, but could not remove backup/,
  );
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "committed a");
  assert.equal(
    (await readdir(root)).some((path) => path.endsWith(".bak")),
    true,
  );
});

test("rechecks each target after preflight and rolls back an intervening external write", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "original a");
  await writeFile(join(root, "b.txt"), "original b");

  let renameCalls = 0;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "a.txt", expected: "original a", content: "changed a" },
        { path: "b.txt", expected: "original b", content: "changed b" },
      ],
      {
        renameFile: async (from, to) => {
          await rename(from, to);
          renameCalls += 1;
          if (renameCalls === 1)
            await writeFile(join(root, "b.txt"), "external change");
        },
      },
    ),
    /File changed after preflight: b\.txt/,
  );

  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "original a");
  assert.equal(await readFile(join(root, "b.txt"), "utf8"), "external change");
  assert.deepEqual((await readdir(root)).sort(), ["a.txt", "b.txt"]);
});

test("does not overwrite an external file created after backup but before stage install", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-install-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const targetPath = join(root, "a.txt");
  await writeFile(targetPath, "original a");
  await writeFile(join(root, "b.txt"), "original b");

  let injected = false;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "a.txt", expected: "original a", content: "committed a" },
        { path: "b.txt", expected: "original b", content: "committed b" },
      ],
      {
        renameFile: async (from, to) => {
          await rename(from, to);
          if (from === targetPath && to.endsWith(".bak")) {
            injected = true;
            await writeFile(targetPath, "concurrent edit");
          }
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /rollback was incomplete/);
      return true;
    },
  );

  assert.equal(injected, true);
  assert.equal(await readFile(targetPath, "utf8"), "concurrent edit");
  assert.equal(await readFile(join(root, "b.txt"), "utf8"), "original b");
  const backup = (await readdir(root)).find(
    (path) => path.startsWith("a.txt.codex-") && path.endsWith(".bak"),
  );
  assert.ok(backup);
  assert.equal(await readFile(join(root, backup), "utf8"), "original a");
  assert.equal(
    (await readdir(root)).some((path) => path.endsWith(".tmp")),
    false,
  );
});

test("preserves an identical external replacement and its backup during rollback", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-installed-identity-race-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const targetPath = join(root, "a.txt");
  const targetMode = 0o640;
  await writeFile(targetPath, "original a", { mode: targetMode });
  await chmod(targetPath, targetMode);
  await writeFile(join(root, "b.txt"), "original b");

  let installCount = 0;
  let transactionStagePath: string | undefined;
  let transactionStageInode: number | undefined;
  let transactionStageMode: number | undefined;
  let externalReplacementInode: number | undefined;
  let stageRetainedUntilLaterFailure = false;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "a.txt", expected: "original a", content: "installed a" },
        { path: "b.txt", expected: "original b", content: "installed b" },
      ],
      {
        linkFile: async (from, to) => {
          if (!from.endsWith(".tmp")) {
            await link(from, to);
            return;
          }
          installCount += 1;
          if (installCount === 2) {
            if (transactionStagePath !== undefined) {
              try {
                const stage = await lstat(transactionStagePath);
                stageRetainedUntilLaterFailure =
                  stage.ino === transactionStageInode &&
                  (stage.mode & 0o777) === transactionStageMode;
              } catch {
                stageRetainedUntilLaterFailure = false;
              }
            }
            throw new Error("injected later install failure");
          }
          const stage = await lstat(from);
          transactionStagePath = from;
          transactionStageInode = stage.ino;
          transactionStageMode = stage.mode & 0o777;
          await link(from, to);
          const replacementPath = `${targetPath}.external`;
          await writeFile(replacementPath, "installed a", {
            mode: targetMode,
            flag: "wx",
          });
          await chmod(replacementPath, targetMode);
          await rename(replacementPath, targetPath);
          externalReplacementInode = (await lstat(targetPath)).ino;
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /rollback was incomplete/);
      assert.ok(
        error.errors.some(
          (cause) =>
            cause instanceof Error &&
            /injected later install failure/.test(cause.message),
        ),
      );
      return true;
    },
  );

  const target = await lstat(targetPath);
  assert.equal(stageRetainedUntilLaterFailure, true);
  assert.equal(await readFile(targetPath, "utf8"), "installed a");
  assert.equal(target.mode & 0o777, targetMode);
  assert.equal(target.mode & 0o777, transactionStageMode);
  assert.equal(target.ino, externalReplacementInode);
  assert.notEqual(target.ino, transactionStageInode);
  assert.equal(await readFile(join(root, "b.txt"), "utf8"), "original b");
  const backupName = (await readdir(root)).find(
    (name) => name.startsWith("a.txt.codex-") && name.endsWith(".bak"),
  );
  assert.ok(backupName);
  assert.equal(await readFile(join(root, backupName), "utf8"), "original a");
  assert.equal(
    (await readdir(root)).some((name) => name.endsWith(".tmp")),
    false,
  );
});

test("does not overwrite an external file created after rollback checks target absence", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-restore-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const targetPath = join(root, "a.txt");
  await writeFile(targetPath, "original a");

  let injected = false;
  let transactionError: unknown;
  await assert.rejects(
    applyFileTransaction(
      root,
      [{ path: "a.txt", expected: "original a", content: "committed a" }],
      {
        linkFile: async (from, to) => {
          if (from.endsWith(".tmp"))
            throw new Error("injected install failure");
          if (from.endsWith(".bak") && to === targetPath) {
            injected = true;
            await writeFile(targetPath, "concurrent edit");
          }
          await link(from, to);
        },
      },
    ),
    (error: unknown) => {
      transactionError = error;
      return true;
    },
  );

  assert.equal(injected, true);
  assert.equal(await readFile(targetPath, "utf8"), "concurrent edit");
  assert.ok(transactionError instanceof AggregateError);
  assert.match(transactionError.message, /rollback was incomplete/);
  const backup = (await readdir(root)).find(
    (path) => path.startsWith("a.txt.codex-") && path.endsWith(".bak"),
  );
  assert.ok(backup);
  assert.equal(await readFile(join(root, backup), "utf8"), "original a");
});

test("preflights hard-link support in every target parent before moving originals", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-link-preflight-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const firstParent = join(root, "first");
  const secondParent = join(root, "second");
  await mkdir(firstParent);
  await mkdir(secondParent);
  await writeFile(join(firstParent, "a.txt"), "original a");
  await writeFile(join(secondParent, "b.txt"), "original b");

  const probedParents: string[] = [];
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "first/a.txt", expected: "original a", content: "changed a" },
        { path: "second/b.txt", expected: "original b", content: "changed b" },
      ],
      {
        probeHardLinkSupport: async (directoryPath) => {
          probedParents.push(directoryPath);
          if (directoryPath === secondParent) {
            throw Object.assign(new Error("operation not supported"), {
              code: "ENOTSUP",
            });
          }
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof FileTransactionPreflightError);
      assert.equal(error.code, "HARD_LINK_UNSUPPORTED");
      return true;
    },
  );

  assert.deepEqual(probedParents, [firstParent, secondParent]);
  assert.equal(
    await readFile(join(firstParent, "a.txt"), "utf8"),
    "original a",
  );
  assert.equal(
    await readFile(join(secondParent, "b.txt"), "utf8"),
    "original b",
  );
  assert.deepEqual(await readdir(firstParent), ["a.txt"]);
  assert.deepEqual(await readdir(secondParent), ["b.txt"]);
});

test("orders preview paths by Unicode scalar value regardless of input order", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-transaction-unicode-preview-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "🧭"));
  await mkdir(join(root, "\uE000"));

  const changes = [
    { path: "🧭/compass.txt", expected: null, content: "compass" },
    { path: "\uE000/private.txt", expected: null, content: "private" },
  ] as const;

  for (const orderedChanges of [changes, [...changes].reverse()]) {
    const result = await applyFileTransaction(root, orderedChanges, {
      dryRun: true,
    });
    assert.deepEqual(
      result.preview.map(({ path }) => path),
      ["\uE000/private.txt", "🧭/compass.txt"],
    );
  }
});

test("probes target parents in Unicode scalar order and reports the first failure", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-transaction-unicode-probe-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const compassParent = join(root, "🧭");
  const privateParent = join(root, "\uE000");
  await mkdir(compassParent);
  await mkdir(privateParent);
  await writeFile(join(compassParent, "compass.txt"), "old compass");
  await writeFile(join(privateParent, "private.txt"), "old private");

  const changes = [
    { path: "🧭/compass.txt", expected: "old compass", content: "new compass" },
    {
      path: "\uE000/private.txt",
      expected: "old private",
      content: "new private",
    },
  ] as const;

  for (const orderedChanges of [changes, [...changes].reverse()]) {
    const probedParents: string[] = [];
    await assert.rejects(
      applyFileTransaction(root, orderedChanges, {
        probeHardLinkSupport: async (directoryPath) => {
          probedParents.push(directoryPath);
          throw Object.assign(new Error("operation not supported"), {
            code: "ENOTSUP",
          });
        },
      }),
      (error: unknown) => {
        assert.ok(error instanceof FileTransactionPreflightError);
        assert.equal(error.code, "HARD_LINK_UNSUPPORTED");
        assert.equal(
          error.message,
          "Hard links are not supported in target directory \uE000.",
        );
        return true;
      },
    );
    assert.deepEqual(probedParents, [privateParent]);
    assert.equal(
      await readFile(join(compassParent, "compass.txt"), "utf8"),
      "old compass",
    );
    assert.equal(
      await readFile(join(privateParent, "private.txt"), "utf8"),
      "old private",
    );
    assert.deepEqual((await readdir(compassParent)).sort(), ["compass.txt"]);
    assert.deepEqual((await readdir(privateParent)).sort(), ["private.txt"]);
  }
});

test("rolls back task deletion when an unchanged Markdown reference changes during commit", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-reference-snapshot-race-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const phaseOnePath = join(root, "workflow/tasks/Demo/P1.task");
  const phaseTwoPath = join(root, "workflow/tasks/Demo/P2.task");
  const specPath = join(root, "specs/ref.spec");
  const markdownPath = join(root, "notes/ref.md");
  const phaseOne =
    "phase P1\n    title One\n    tasks\n" +
    "        T1\n            title Eligible tombstone\n            status tombstone\n            priority low\n            deletion_reason\n                Wait for reference checks.\n            cleanup_when_unreferenced true\n";
  const phaseOneAfterDelete = "phase P1\n    title One\n    tasks\n";
  const phaseTwo =
    "phase P2\n    title Two\n    tasks\n" +
    "        T2\n            title Other task\n            status open\n            priority high\n";
  const spec = "spec Ref\nstatus proposed\nbasis inferred\nlocation tests\n";
  const markdown = "# Notes\n\nNo references yet.\n";
  await mkdir(join(root, "workflow/tasks/Demo"), { recursive: true });
  await mkdir(join(root, "specs"), { recursive: true });
  await mkdir(join(root, "notes"), { recursive: true });
  await writeFile(phaseOnePath, phaseOne);
  await writeFile(phaseTwoPath, phaseTwo);
  await writeFile(specPath, spec);
  await writeFile(markdownPath, markdown);
  const snapshot = await captureRepositorySourceSnapshot(root);
  const changedMarkdown =
    "# Notes\n\n```spec\nspec Ref\nstatus proposed\nbasis inferred\nlocation docs\nderives_from [@task.Demo.T1]\n```\n";

  let changedReference = false;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/Demo/P1.task",
          expected: phaseOne,
          content: phaseOneAfterDelete,
        },
        {
          path: "workflow/tasks/Demo/P2.task",
          expected: phaseTwo,
          content: phaseTwo.replace("Other task", "Other task updated"),
        },
      ],
      {
        assertReadSnapshot: () =>
          assertRepositorySourceSnapshot(
            root,
            snapshot,
            new Set([
              "workflow/tasks/Demo/P1.task",
              "workflow/tasks/Demo/P2.task",
            ]),
          ),
        linkFile: async (from, to) => {
          await link(from, to);
          if (
            !changedReference &&
            to === phaseOnePath &&
            from.endsWith(".tmp")
          ) {
            changedReference = true;
            await writeFile(markdownPath, changedMarkdown);
          }
        },
      },
    ),
    /Repository source changed after preflight: notes\/ref\.md/,
  );

  assert.equal(changedReference, true);
  assert.equal(await readFile(phaseOnePath, "utf8"), phaseOne);
  assert.equal(await readFile(phaseTwoPath, "utf8"), phaseTwo);
  assert.equal(await readFile(specPath, "utf8"), spec);
  assert.equal(await readFile(markdownPath, "utf8"), changedMarkdown);
});

test("rolls back task deletion when a new spec candidate appears during commit", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-reference-inventory-race-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const phaseOnePath = join(root, "workflow/tasks/Demo/P1.task");
  const phaseTwoPath = join(root, "workflow/tasks/Demo/P2.task");
  const newSpecPath = join(root, "specs/new-ref.spec");
  const phaseOne =
    "phase P1\n    title One\n    tasks\n" +
    "        T1\n            title Eligible tombstone\n            status tombstone\n            priority low\n            deletion_reason\n                Wait for reference checks.\n            cleanup_when_unreferenced true\n";
  const phaseOneAfterDelete = "phase P1\n    title One\n    tasks\n";
  const phaseTwo =
    "phase P2\n    title Two\n    tasks\n" +
    "        T2\n            title Other task\n            status open\n            priority high\n";
  await mkdir(join(root, "workflow/tasks/Demo"), { recursive: true });
  await writeFile(phaseOnePath, phaseOne);
  await writeFile(phaseTwoPath, phaseTwo);
  const snapshot = await captureRepositorySourceSnapshot(root);
  const newSpec =
    "spec NewReference\nstatus proposed\nbasis inferred\nlocation tests\nderives_from [@task.Demo.T1]\n";

  let addedReference = false;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/Demo/P1.task",
          expected: phaseOne,
          content: phaseOneAfterDelete,
        },
        {
          path: "workflow/tasks/Demo/P2.task",
          expected: phaseTwo,
          content: phaseTwo.replace("Other task", "Other task updated"),
        },
      ],
      {
        assertReadSnapshot: () =>
          assertRepositorySourceSnapshot(
            root,
            snapshot,
            new Set([
              "workflow/tasks/Demo/P1.task",
              "workflow/tasks/Demo/P2.task",
            ]),
          ),
        linkFile: async (from, to) => {
          await link(from, to);
          if (!addedReference && to === phaseOnePath && from.endsWith(".tmp")) {
            addedReference = true;
            await mkdir(join(root, "specs"), { recursive: true });
            await writeFile(newSpecPath, newSpec);
          }
        },
      },
    ),
    /Repository source inventory changed after preflight/,
  );

  assert.equal(addedReference, true);
  assert.equal(await readFile(phaseOnePath, "utf8"), phaseOne);
  assert.equal(await readFile(phaseTwoPath, "utf8"), phaseTwo);
  assert.equal(await readFile(newSpecPath, "utf8"), newSpec);
});

test("rechecks the full read-only source snapshot 2T + 2 times for 16 transaction targets", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-snapshot-scale-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const taskDirectory = join(root, "workflow/tasks/Scale");
  await mkdir(taskDirectory, { recursive: true });
  await mkdir(join(root, "notes"), { recursive: true });
  await writeFile(
    join(root, "notes/non-target.md"),
    "unchanged snapshot source\n",
  );

  const changes = Array.from({ length: 16 }, (_, index) => {
    const task = `T${String(index + 1).padStart(2, "0")}`;
    const path = `workflow/tasks/Scale/${task}.task`;
    const expected = `task ${task}\nstatus open\n`;
    return { path, expected, content: `task ${task}\nstatus in-progress\n` };
  });
  for (const change of changes) {
    await writeFile(join(root, change.path), change.expected);
  }
  const snapshot = await captureRepositorySourceSnapshot(root);
  const targetPaths = new Set(changes.map(({ path }) => path));
  let readSnapshotRechecks = 0;

  const result = await applyFileTransaction(root, changes, {
    assertReadSnapshot: async () => {
      readSnapshotRechecks += 1;
      await assertRepositorySourceSnapshot(root, snapshot, targetPaths);
    },
  });

  assert.equal(result.written, true);
  assert.equal(result.preview.length, 16);
  assert.equal(readSnapshotRechecks, 2 * changes.length + 2);
  assert.equal(readSnapshotRechecks, 34);
  assert.equal(
    await readFile(join(root, "notes/non-target.md"), "utf8"),
    "unchanged snapshot source\n",
  );
});

test("commits file creation and deletion together", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-create-delete-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "remove.txt"), "old contents");

  const result = await applyFileTransaction(root, [
    { path: "create.txt", expected: null, content: "new contents" },
    { path: "remove.txt", expected: "old contents", content: null },
  ]);

  assert.deepEqual(
    result.preview.map(({ action }) => action),
    ["create", "delete"],
  );
  assert.equal(result.written, true);
  assert.equal(
    await readFile(join(root, "create.txt"), "utf8"),
    "new contents",
  );
  await assert.rejects(readFile(join(root, "remove.txt"), "utf8"), {
    code: "ENOENT",
  });
});

test("rolls back file creation and deletion when a later install fails", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-create-delete-rollback-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "original a");
  await writeFile(join(root, "delete.txt"), "original delete");

  let linkCalls = 0;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "a.txt", expected: "original a", content: "changed a" },
        { path: "delete.txt", expected: "original delete", content: null },
        { path: "new.txt", expected: null, content: "new contents" },
      ],
      {
        linkFile: async (from, to) => {
          linkCalls += 1;
          if (linkCalls === 2)
            throw new Error("injected create install failure");
          await link(from, to);
        },
      },
    ),
    /injected create install failure/,
  );

  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "original a");
  assert.equal(
    await readFile(join(root, "delete.txt"), "utf8"),
    "original delete",
  );
  await assert.rejects(readFile(join(root, "new.txt"), "utf8"), {
    code: "ENOENT",
  });
  assert.deepEqual((await readdir(root)).sort(), ["a.txt", "delete.txt"]);
});

test("preserves an external write and backup when rollback finds a changed committed target", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-rollback-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "original a");
  await writeFile(join(root, "b.txt"), "original b");

  let linkCalls = 0;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "a.txt", expected: "original a", content: "committed a" },
        { path: "b.txt", expected: "original b", content: "new b" },
      ],
      {
        linkFile: async (from, to) => {
          linkCalls += 1;
          if (linkCalls === 2)
            throw new Error("injected later install failure");
          await link(from, to);
          if (linkCalls === 1)
            await writeFile(join(root, "a.txt"), "external a");
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /rollback was incomplete/);
      return true;
    },
  );

  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "external a");
  assert.equal(await readFile(join(root, "b.txt"), "utf8"), "original b");
  assert.equal(
    (await readdir(root)).some(
      (path) => path.startsWith("a.txt.codex-") && path.endsWith(".bak"),
    ),
    true,
  );
});

test("preserves an externally changed created target during rollback", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-create-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "original a");
  await writeFile(join(root, "z.txt"), "original z");

  let linkCalls = 0;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "a.txt", expected: "original a", content: "changed a" },
        { path: "new.txt", expected: null, content: "created" },
        { path: "z.txt", expected: "original z", content: "changed z" },
      ],
      {
        linkFile: async (from, to) => {
          linkCalls += 1;
          if (linkCalls === 3)
            throw new Error("injected later install failure");
          await link(from, to);
          if (linkCalls === 2)
            await writeFile(join(root, "new.txt"), "external create edit");
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /rollback was incomplete/);
      return true;
    },
  );

  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "original a");
  assert.equal(
    await readFile(join(root, "new.txt"), "utf8"),
    "external create edit",
  );
  assert.equal(await readFile(join(root, "z.txt"), "utf8"), "original z");
});

test("preserves an externally recreated deleted target and retains its backup during rollback", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-delete-race-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.txt"), "original a");
  await writeFile(join(root, "delete.txt"), "original delete");
  await writeFile(join(root, "z.txt"), "original z");

  let renameCalls = 0;
  let linkCalls = 0;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "a.txt", expected: "original a", content: "changed a" },
        { path: "delete.txt", expected: "original delete", content: null },
        { path: "z.txt", expected: "original z", content: "changed z" },
      ],
      {
        renameFile: async (from, to) => {
          renameCalls += 1;
          await rename(from, to);
          if (renameCalls === 3)
            await writeFile(join(root, "delete.txt"), "external recreate");
        },
        linkFile: async (from, to) => {
          linkCalls += 1;
          if (linkCalls === 2)
            throw new Error("injected later install failure");
          await link(from, to);
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /rollback was incomplete/);
      return true;
    },
  );

  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "original a");
  assert.equal(
    await readFile(join(root, "delete.txt"), "utf8"),
    "external recreate",
  );
  assert.equal(await readFile(join(root, "z.txt"), "utf8"), "original z");
  assert.equal(
    (await readdir(root)).some(
      (path) => path.startsWith("delete.txt.codex-") && path.endsWith(".bak"),
    ),
    true,
  );
});

test("previews and creates explicitly requested repository-relative parent directories", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-new-parent-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow/tasks"), { recursive: true });
  const changes = [
    {
      path: "workflow/tasks/NewEpic/P1.task",
      expected: null,
      content: "phase P1\n",
    },
  ];

  const preview = await applyFileTransaction(root, changes, {
    dryRun: true,
    createDirectories: ["workflow/tasks/NewEpic"],
  });

  assert.equal(preview.written, false);
  assert.deepEqual(
    preview.preview.map(({ action }) => action),
    ["create"],
  );
  await assert.rejects(lstat(join(root, "workflow/tasks/NewEpic")), {
    code: "ENOENT",
  });

  const result = await applyFileTransaction(root, changes, {
    createDirectories: ["workflow/tasks/NewEpic"],
  });
  assert.equal(result.written, true);
  assert.equal(
    await readFile(join(root, "workflow/tasks/NewEpic/P1.task"), "utf8"),
    "phase P1\n",
  );
});

test("creates explicitly listed missing ancestors parent-first", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-multiple-parent-directories-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));

  const result = await applyFileTransaction(
    root,
    [
      {
        path: "workflow/plans/Roadmap.plan",
        expected: null,
        content: "plan Roadmap\n",
      },
      {
        path: "workflow/tasks/Build/epic.task",
        expected: null,
        content: "epic Build\n",
      },
    ],
    {
      createDirectories: [
        "workflow/tasks/Build",
        "workflow/plans",
        "workflow",
        "workflow/tasks",
      ],
    },
  );

  assert.equal(result.written, true);
  assert.equal(
    await readFile(join(root, "workflow/plans/Roadmap.plan"), "utf8"),
    "plan Roadmap\n",
  );
  assert.equal(
    await readFile(join(root, "workflow/tasks/Build/epic.task"), "utf8"),
    "epic Build\n",
  );
});

test("rejects symlinked ancestors when preflighting an opt-in directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-parent-symlink-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  const externalDirectory = join(root, "external");
  await mkdir(externalDirectory);
  await mkdir(join(root, "workflow"));
  await symlink(externalDirectory, join(root, "workflow/tasks"));

  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/NewEpic/P1.task",
          expected: null,
          content: "phase P1\n",
        },
      ],
      { createDirectories: ["workflow/tasks/NewEpic"] },
    ),
    /Mutation parent must be a real directory/,
  );
  await assert.rejects(lstat(join(externalDirectory, "NewEpic")), {
    code: "ENOENT",
  });
});

test("preserves concurrent content and reports incomplete cleanup of a created parent", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-parent-rollback-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow/tasks"), { recursive: true });
  await writeFile(join(root, "z.txt"), "original z");

  let renameCalls = 0;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/NewEpic/P1.task",
          expected: null,
          content: "phase P1\n",
        },
        { path: "z.txt", expected: "original z", content: "changed z" },
      ],
      {
        createDirectories: ["workflow/tasks/NewEpic"],
        renameFile: async (from, to) => {
          renameCalls += 1;
          await rename(from, to);
          if (renameCalls === 1) {
            await writeFile(
              join(root, "workflow/tasks/NewEpic/external.txt"),
              "concurrent content",
            );
          }
        },
        linkFile: async (from, to) => {
          if (from.endsWith(".tmp") && to.endsWith("/z.txt")) {
            throw new Error("injected later install failure");
          }
          await link(from, to);
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.match(error.message, /rollback was incomplete/);
      assert.ok(
        error.errors.some(
          (cause) =>
            cause instanceof Error &&
            /Could not remove transaction-created directory/.test(
              cause.message,
            ),
        ),
      );
      return true;
    },
  );

  assert.equal(await readFile(join(root, "z.txt"), "utf8"), "original z");
  assert.equal(
    await readFile(join(root, "workflow/tasks/NewEpic/external.txt"), "utf8"),
    "concurrent content",
  );
  await assert.rejects(
    readFile(join(root, "workflow/tasks/NewEpic/P1.task"), "utf8"),
    {
      code: "ENOENT",
    },
  );
});

test("removes an empty transaction-created parent after a successful rollback", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-parent-empty-rollback-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow/tasks"), { recursive: true });
  await writeFile(join(root, "z.txt"), "original z");

  let linkCalls = 0;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/NewEpic/P1.task",
          expected: null,
          content: "phase P1\n",
        },
        { path: "z.txt", expected: "original z", content: "changed z" },
      ],
      {
        createDirectories: ["workflow/tasks/NewEpic"],
        linkFile: async (from, to) => {
          linkCalls += 1;
          if (linkCalls === 2)
            throw new Error("injected later install failure");
          await link(from, to);
        },
      },
    ),
    /injected later install failure/,
  );

  assert.equal(await readFile(join(root, "z.txt"), "utf8"), "original z");
  await assert.rejects(lstat(join(root, "workflow/tasks/NewEpic")), {
    code: "ENOENT",
  });
});

test("preserves file mode when replacing a source path with a new path", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-mode-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "old"));
  await mkdir(join(root, "new"));
  await writeFile(join(root, "old/source.txt"), "same contents", {
    mode: 0o640,
  });

  await applyFileTransaction(root, [
    { path: "old/source.txt", expected: "same contents", content: null },
    {
      path: "new/destination.txt",
      expected: null,
      content: "same contents",
      mode: 0o640,
    },
  ]);

  await assert.rejects(lstat(join(root, "old/source.txt")), { code: "ENOENT" });
  assert.equal(
    (await lstat(join(root, "new/destination.txt"))).mode & 0o777,
    0o640,
  );
});

test("rejects unrequested nested parents below an opt-in directory", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-unrequested-parent-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow/tasks"), { recursive: true });

  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/NewEpic/nested/P1.task",
          expected: null,
          content: "phase P1\n",
        },
      ],
      {
        dryRun: true,
        createDirectories: ["workflow/tasks/NewEpic"],
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof FileTransactionPreflightError);
      assert.equal(error.code, "CREATE_DIRECTORY_NESTED");
      assert.match(
        error.message,
        /Every missing target ancestor must be requested for creation/,
      );
      return true;
    },
  );
  await assert.rejects(lstat(join(root, "workflow/tasks/NewEpic")), {
    code: "ENOENT",
  });

  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/NewEpic/nested/P1.task",
          expected: null,
          content: "phase P1\n",
        },
      ],
      { createDirectories: ["workflow/tasks/NewEpic"] },
    ),
    (error: unknown) => {
      assert.ok(error instanceof FileTransactionPreflightError);
      assert.equal(error.code, "CREATE_DIRECTORY_NESTED");
      return true;
    },
  );
  await assert.rejects(lstat(join(root, "workflow/tasks/NewEpic")), {
    code: "ENOENT",
  });
  await assert.rejects(lstat(join(root, "workflow/tasks/NewEpic/nested")), {
    code: "ENOENT",
  });
  await assert.rejects(
    lstat(join(root, "workflow/tasks/NewEpic/nested/P1.task")),
    {
      code: "ENOENT",
    },
  );
});

test("rejects unused transaction-created directories with a coded preflight error", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-directory-scope-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow/tasks"), { recursive: true });

  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/NewEpic/P1.task",
          expected: null,
          content: "phase P1\n",
        },
      ],
      {
        createDirectories: [
          "workflow/tasks/NewEpic",
          "workflow/tasks/OtherEpic",
        ],
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof FileTransactionPreflightError);
      assert.equal(error.code, "CREATE_DIRECTORY_NOT_IMMEDIATE_PARENT");
      return true;
    },
  );

  await assert.rejects(lstat(join(root, "workflow/tasks/NewEpic")), {
    code: "ENOENT",
  });
  await assert.rejects(lstat(join(root, "workflow/tasks/OtherEpic")), {
    code: "ENOENT",
  });
  await assert.rejects(lstat(join(root, "workflow/tasks/NewEpic/P1.task")), {
    code: "ENOENT",
  });

  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/P1.task",
          expected: null,
          content: "phase P1\n",
        },
      ],
      { createDirectories: ["workflow/tasks/NewEpic"] },
    ),
    (error: unknown) => {
      assert.ok(error instanceof FileTransactionPreflightError);
      assert.equal(error.code, "CREATE_DIRECTORY_NOT_IMMEDIATE_PARENT");
      return true;
    },
  );
  await assert.rejects(lstat(join(root, "workflow/tasks/NewEpic")), {
    code: "ENOENT",
  });
});

test("installs files before applying a restrictive created-directory mode", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-file-directory-mode-"));
  const directory = join(root, "workflow/tasks/NewEpic");
  t.after(async () => {
    try {
      await chmod(directory, 0o700);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
    }
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, "workflow/tasks"), { recursive: true });

  await applyFileTransaction(
    root,
    [
      {
        path: "workflow/tasks/NewEpic/P1.task",
        expected: null,
        content: "phase P1\n",
      },
    ],
    {
      createDirectories: ["workflow/tasks/NewEpic"],
      createDirectoryMode: 0o555,
    },
  );

  assert.equal(
    await readFile(join(directory, "P1.task"), "utf8"),
    "phase P1\n",
  );
  assert.equal((await lstat(directory)).mode & 0o777, 0o555);
});

test("rolls back installed files if the final created-directory chmod fails", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-directory-mode-failure-"),
  );
  const directory = join(root, "workflow/tasks/NewEpic");
  t.after(async () => {
    try {
      await chmod(directory, 0o700);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
    }
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(root, "workflow/tasks"), { recursive: true });

  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "workflow/tasks/NewEpic/P1.task",
          expected: null,
          content: "phase P1\n",
        },
      ],
      {
        createDirectories: ["workflow/tasks/NewEpic"],
        createDirectoryMode: 0o555,
        chmodDirectory: async (path: string, mode: number) => {
          await chmod(path, mode);
          throw new Error("injected directory chmod failure");
        },
      },
    ),
    /injected directory chmod failure/,
  );

  await assert.rejects(lstat(directory), { code: "ENOENT" });
  await assert.rejects(readFile(join(directory, "P1.task"), "utf8"), {
    code: "ENOENT",
  });
});

test("restores a temporarily writable source directory after preflight and commit failures", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-file-source-directory-mode-"),
  );
  const sourceDirectory = join(root, "source");
  const destinationDirectory = join(root, "destination");
  t.after(async () => {
    try {
      await chmod(sourceDirectory, 0o700);
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
    }
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(sourceDirectory);
  await writeFile(join(sourceDirectory, "old.txt"), "original source");
  await writeFile(join(root, "z.txt"), "original z");
  await chmod(sourceDirectory, 0o555);

  let linkCalls = 0;
  await assert.rejects(
    applyFileTransaction(
      root,
      [
        { path: "destination/new.txt", expected: null, content: "new file" },
        { path: "source/old.txt", expected: "original source", content: null },
        { path: "z.txt", expected: "original z", content: "changed z" },
      ],
      {
        createDirectories: ["destination"],
        createDirectoryMode: 0o555,
        temporarilyWritableDirectory: { path: "source", expectedMode: 0o555 },
        linkFile: async (from, to) => {
          linkCalls += 1;
          if (linkCalls === 2)
            throw new Error("injected later install failure");
          await link(from, to);
        },
      },
    ),
    /injected later install failure/,
  );

  assert.equal(
    await readFile(join(sourceDirectory, "old.txt"), "utf8"),
    "original source",
  );
  assert.equal((await lstat(sourceDirectory)).mode & 0o777, 0o555);
  assert.equal(await readFile(join(root, "z.txt"), "utf8"), "original z");
  await assert.rejects(lstat(destinationDirectory), { code: "ENOENT" });

  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "destination-mode-failure/new.txt",
          expected: null,
          content: "new file",
        },
        { path: "source/old.txt", expected: "original source", content: null },
      ],
      {
        createDirectories: ["destination-mode-failure"],
        createDirectoryMode: 0o555,
        temporarilyWritableDirectory: { path: "source", expectedMode: 0o555 },
        chmodDirectory: async (path, mode) => {
          await chmod(path, mode);
          throw new Error("injected final directory mode failure");
        },
      },
    ),
    /injected final directory mode failure/,
  );
  assert.equal(
    await readFile(join(sourceDirectory, "old.txt"), "utf8"),
    "original source",
  );
  assert.equal((await lstat(sourceDirectory)).mode & 0o777, 0o555);
  await assert.rejects(lstat(join(root, "destination-mode-failure")), {
    code: "ENOENT",
  });

  await assert.rejects(
    applyFileTransaction(
      root,
      [
        {
          path: "preflight-failure/new.txt",
          expected: null,
          content: "new file",
        },
        { path: "source/old.txt", expected: "stale", content: null },
      ],
      {
        createDirectories: ["preflight-failure"],
        createDirectoryMode: 0o555,
        temporarilyWritableDirectory: { path: "source", expectedMode: 0o555 },
      },
    ),
    /File changed after preflight/,
  );
  assert.equal((await lstat(sourceDirectory)).mode & 0o777, 0o555);
  await assert.rejects(lstat(join(root, "preflight-failure")), {
    code: "ENOENT",
  });
});
