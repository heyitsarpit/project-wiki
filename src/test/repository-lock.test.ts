import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import { createInterface } from "node:readline";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  symlink,
} from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { flock } from "fs-ext";
import { withRepositoryLock } from "../repository-lock.js";
import { repairSpecIndex } from "../repository.js";
import { migrateSpecReferences } from "../spec-reference-migration.js";
import { cleanupTombstones, renameLogicalId } from "../workflow-mutations.js";

const repositoryLockModule = fileURLToPath(
  new URL("../repository-lock.js", import.meta.url),
);

async function writeRepositoryFile(
  root: string,
  path: string,
  contents: string,
): Promise<void> {
  const absolutePath = join(root, path);
  await mkdir(dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, contents, "utf8");
}

async function createLockSandbox(t: {
  after(callback: () => void | Promise<void>): void;
}) {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-repository-lock-"));
  const previousStateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = join(sandbox, "state");
  t.after(async () => {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousStateHome;
    await rm(sandbox, { recursive: true, force: true });
  });
  return {
    sandbox,
    stateDirectory: process.env.XDG_STATE_HOME,
  };
}

async function makeTaskRepository(root: string): Promise<void> {
  await writeRepositoryFile(
    root,
    "workflow/tasks/Demo/epic.task",
    "epic Demo\n    title Demo\n    status active\n",
  );
  await writeRepositoryFile(
    root,
    "workflow/tasks/Demo/P1.task",
    "phase P1\n    title Build\n    tasks\n        T1\n            title First\n            status open\n            priority high\n",
  );
}

function waitForLine(
  stream: NodeJS.ReadableStream,
  child: ReturnType<typeof spawn>,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const lines = createInterface({ input: stream });
    const cleanup = () => {
      lines.close();
      child.off("exit", exitedEarly);
      child.off("error", failed);
    };
    const exitedEarly = (
      code: number | null,
      signal: NodeJS.Signals | null,
    ) => {
      cleanup();
      reject(
        new Error(
          `Lock-holder exited before ready (code ${code}, signal ${signal}).`,
        ),
      );
    };
    const failed = (error: Error) => {
      cleanup();
      reject(error);
    };
    lines.once("line", (line) => {
      cleanup();
      resolve(line);
    });
    lines.once("error", failed);
    child.once("exit", exitedEarly);
    child.once("error", failed);
  });
}

function tryNonblockingExclusiveLock(fileDescriptor: number): Promise<void> {
  return new Promise((resolve, reject) => {
    flock(fileDescriptor, "exnb", (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

test("repository-lock module loads when fs-ext is unavailable", async (t) => {
  const { sandbox } = await createLockSandbox(t);
  const loaderPath = join(sandbox, "block-fs-ext-loader.mjs");
  await writeFile(
    loaderPath,
    [
      "export async function resolve(specifier, context, nextResolve) {",
      '  if (specifier === "fs-ext") {',
      "    const error = new Error(\"Cannot find package 'fs-ext'\");",
      '    error.code = "ERR_MODULE_NOT_FOUND";',
      "    throw error;",
      "  }",
      "  return nextResolve(specifier, context);",
      "}",
    ].join("\n"),
    "utf8",
  );

  const child = spawn(
    process.execPath,
    [
      "--no-warnings",
      "--experimental-loader",
      pathToFileURL(loaderPath).href,
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(pathToFileURL(repositoryLockModule).href)}); process.stdout.write("READY\\n");`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  const [exitCode] = (await once(child, "close")) as [
    number | null,
    NodeJS.Signals | null,
  ];

  assert.equal(
    exitCode,
    0,
    `module import failed: ${Buffer.concat(stderr).toString("utf8")}`,
  );
  assert.equal(Buffer.concat(stdout).toString("utf8"), "READY\n");
});

test("repository locks serialize aliases, release after handled failures, and leave a stable inode", async (t) => {
  const { sandbox, stateDirectory } = await createLockSandbox(t);
  const root = join(sandbox, "repo");
  const alias = join(sandbox, "repo-alias");
  await mkdir(root);
  await symlink(root, alias, "dir");

  let releaseFirst!: () => void;
  let firstLocked!: () => void;
  const firstAcquired = new Promise<void>((resolve) => (firstLocked = resolve));
  const firstRelease = new Promise<void>((resolve) => (releaseFirst = resolve));
  let secondEntered = false;
  const first = withRepositoryLock(root, async () => {
    firstLocked();
    await firstRelease;
  });
  await firstAcquired;
  const second = withRepositoryLock(alias, async () => {
    secondEntered = true;
  });

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(
    secondEntered,
    false,
    "a real-path alias must wait for the same OS lock",
  );
  releaseFirst();
  await Promise.all([first, second]);
  assert.equal(secondEntered, true);

  const lockDirectory = join(stateDirectory!, "workflow", "locks");
  const lockFiles = await readdir(lockDirectory);
  assert.equal(lockFiles.length, 1);
  const lockPath = join(lockDirectory, lockFiles[0]!);
  const before = await lstat(lockPath);
  await assert.rejects(
    withRepositoryLock(root, async () => {
      throw new Error("handled operation failure");
    }),
    /handled operation failure/,
  );
  await withRepositoryLock(root, async () => undefined);
  const after = await lstat(lockPath);
  assert.equal(
    after.ino,
    before.ino,
    "the coordination inode must not be unlinked or replaced",
  );
  if (process.platform !== "win32") {
    assert.equal(
      after.mode & 0o077,
      0,
      "the lock file must not be accessible to other users",
    );
  }
});

test("aborted waiters never enter the critical section and do not retain the descriptor", async (t) => {
  const { sandbox } = await createLockSandbox(t);
  const root = join(sandbox, "repo");
  await mkdir(root);

  let releaseFirst!: () => void;
  let firstLocked!: () => void;
  const firstAcquired = new Promise<void>((resolve) => (firstLocked = resolve));
  const firstRelease = new Promise<void>((resolve) => (releaseFirst = resolve));
  const first = withRepositoryLock(root, async () => {
    firstLocked();
    await firstRelease;
  });
  await firstAcquired;

  const controller = new AbortController();
  let waiterEntered = false;
  const waiter = withRepositoryLock(
    root,
    async () => {
      waiterEntered = true;
    },
    { signal: controller.signal },
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  controller.abort(new Error("test cancelled"));
  await assert.rejects(waiter);
  assert.equal(waiterEntered, false);

  releaseFirst();
  await first;
  await withRepositoryLock(root, async () => undefined);
});

test("cancellation after admission cannot release the lock before the protected operation ends", async (t) => {
  const { sandbox } = await createLockSandbox(t);
  const root = join(sandbox, "repo");
  await mkdir(root);

  let releaseFirst!: () => void;
  let firstLocked!: () => void;
  const firstAcquired = new Promise<void>((resolve) => (firstLocked = resolve));
  const firstRelease = new Promise<void>((resolve) => (releaseFirst = resolve));
  const controller = new AbortController();
  const first = withRepositoryLock(
    root,
    async () => {
      firstLocked();
      await firstRelease;
    },
    { signal: controller.signal },
  );
  await firstAcquired;

  let secondEntered = false;
  const second = withRepositoryLock(root, async () => {
    secondEntered = true;
  });
  controller.abort(new Error("cancel after admission"));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(secondEntered, false);

  releaseFirst();
  await Promise.allSettled([first, second]);
  assert.equal(secondEntered, true);
});

test("processes contend on one lock inode and the OS releases it after SIGKILL", async (t) => {
  const { sandbox, stateDirectory } = await createLockSandbox(t);
  const root = join(sandbox, "repo");
  await mkdir(root);
  const childCode = [
    `const { withRepositoryLock } = await import(${JSON.stringify(new URL(`file://${repositoryLockModule}`).href)});`,
    `await withRepositoryLock(process.argv[1], async () => {`,
    `  process.stdout.write("LOCKED\\n");`,
    `  process.stdin.resume();`,
    `  await new Promise((resolve) => process.stdin.once("data", resolve));`,
    `});`,
  ].join("\n");
  const child = spawn(
    process.execPath,
    ["--input-type=module", "-e", childCode, root],
    {
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const stderr: Buffer[] = [];
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  assert.equal(await waitForLine(child.stdout, child), "LOCKED");

  const lockDirectory = join(stateDirectory!, "workflow", "locks");
  const [lockName] = await readdir(lockDirectory);
  assert.ok(lockName);
  const lockPath = join(lockDirectory, lockName);
  const beforeKill = await lstat(lockPath);

  // The test runner is a different OS process from the child holding the lock. An immediate
  // nonblocking flock attempt is the synchronization barrier; no timing delay is involved.
  const contender = await open(lockPath, constants.O_RDWR);
  try {
    await assert.rejects(
      tryNonblockingExclusiveLock(contender.fd),
      (error: unknown) => {
        return (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error.code === "EAGAIN" || error.code === "EWOULDBLOCK")
        );
      },
    );
  } finally {
    await contender.close();
  }
  assert.equal(
    child.exitCode,
    null,
    "the lock holder must still be alive after the probe",
  );

  assert.equal(child.kill("SIGKILL"), true);
  const [exitCode, exitSignal] = (await once(child, "exit")) as [
    number | null,
    NodeJS.Signals | null,
  ];
  assert.equal(exitCode, null);
  assert.equal(exitSignal, "SIGKILL");

  let entered = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      withRepositoryLock(root, async () => {
        entered = true;
      }),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () =>
            reject(
              new Error(
                `OS lock was not released: ${Buffer.concat(stderr).toString("utf8")}`,
              ),
            ),
          2_000,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
  assert.equal(entered, true);
  const afterKill = await lstat(lockPath);
  assert.equal(afterKill.ino, beforeKill.ino);
});

test("queued rename validates the repository only after acquiring the lock", async (t) => {
  const { sandbox } = await createLockSandbox(t);
  const root = join(sandbox, "repo");
  await mkdir(root);
  await makeTaskRepository(root);
  const phasePath = join(root, "workflow/tasks/Demo/P1.task");
  const originalPhase = await readFile(phasePath, "utf8");

  let releaseLock!: () => void;
  let lockAcquired!: () => void;
  const acquired = new Promise<void>((resolve) => (lockAcquired = resolve));
  const release = new Promise<void>((resolve) => (releaseLock = resolve));
  const holder = withRepositoryLock(root, async () => {
    lockAcquired();
    await release;
  });
  await acquired;

  const rename = renameLogicalId(root, {
    kind: "task",
    epicId: "Demo",
    oldId: "T1",
    newId: "T1A",
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  await writeRepositoryFile(
    root,
    "broken.spec",
    "spec Broken\nstatus unknown\n",
  );
  releaseLock();
  await holder;

  const result = await rename;
  assert.ok(
    result.diagnostics.length > 0,
    "the queued rename must validate the post-queue state",
  );
  assert.equal(await readFile(phasePath, "utf8"), originalPhase);
});

test("every public mutation acquires the repository lock before reading repository contents", async (t) => {
  const { sandbox } = await createLockSandbox(t);
  const root = join(sandbox, "repo");
  await mkdir(root);
  await makeTaskRepository(root);
  const before = await readFile(
    join(root, "workflow/tasks/Demo/P1.task"),
    "utf8",
  );

  const blockedStateHome = join(sandbox, "state-is-a-file");
  await writeFile(blockedStateHome, "cannot create lock subdirectory");
  process.env.XDG_STATE_HOME = blockedStateHome;
  const renames = [
    { kind: "task", epicId: "Demo", oldId: "missing", newId: "T2" },
    { kind: "plan", oldId: "missing", newId: "OtherPlan" },
    { kind: "plan-object", planId: "MissingPlan", oldId: "O1", newId: "O2" },
    { kind: "epic", oldId: "MissingEpic", newId: "OtherEpic" },
    { kind: "phase", epicId: "Demo", oldId: "P9", newId: "P10" },
  ] as const;
  const publicMutations = [
    ...renames.map((request) => () => renameLogicalId(root, request)),
    () => cleanupTombstones(root),
    () => migrateSpecReferences(root),
    () => repairSpecIndex(root),
  ];

  for (const mutate of publicMutations) {
    await assert.rejects(mutate(), /ENOTDIR|not a directory/i);
  }
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    before,
  );
  assert.deepEqual(await readdir(join(root, "workflow/tasks/Demo")), [
    "P1.task",
    "epic.task",
  ]);
});

test("queued spec-index repair discovers new files after lock acquisition", async (t) => {
  const { sandbox } = await createLockSandbox(t);
  const root = join(sandbox, "repo");
  await mkdir(root);

  let releaseLock!: () => void;
  let lockAcquired!: () => void;
  const acquired = new Promise<void>((resolve) => (lockAcquired = resolve));
  const release = new Promise<void>((resolve) => (releaseLock = resolve));
  const holder = withRepositoryLock(root, async () => {
    lockAcquired();
    await release;
  });
  await acquired;

  const repair = repairSpecIndex(root);
  await new Promise((resolve) => setTimeout(resolve, 60));
  await writeRepositoryFile(
    root,
    "specs/New.spec",
    "spec New\nstatus proposed\nbasis inferred\nlocation tests\n",
  );
  releaseLock();
  await holder;

  const result = await repair;
  assert.deepEqual(result.paths, ["specs/New.spec"]);
  assert.equal(
    await readFile(join(root, "workflow/spec.index"), "utf8"),
    "specs/New.spec\n",
  );
});

test("concurrent ID renames validate and commit in lock order", async (t) => {
  const { sandbox } = await createLockSandbox(t);
  const root = join(sandbox, "repo");
  await mkdir(root);
  await makeTaskRepository(root);
  await writeRepositoryFile(root, "workflow/spec.index", "");

  const first = renameLogicalId(root, {
    kind: "task",
    epicId: "Demo",
    oldId: "T1",
    newId: "T1A",
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  const second = renameLogicalId(root, {
    kind: "task",
    epicId: "Demo",
    oldId: "T1A",
    newId: "T1B",
  });

  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.written, true);
  assert.equal(secondResult.written, true);
  const phase = await readFile(
    join(root, "workflow/tasks/Demo/P1.task"),
    "utf8",
  );
  assert.match(phase, /\n        T1B\n/);
  assert.doesNotMatch(phase, /\n        T1A\n/);
});

test("lock acquisition failure leaves each mutator's repository unchanged", async (t) => {
  const { sandbox } = await createLockSandbox(t);
  const root = join(sandbox, "repo");
  await mkdir(root);
  await makeTaskRepository(root);
  const before = await readFile(
    join(root, "workflow/tasks/Demo/P1.task"),
    "utf8",
  );
  const blockedStateHome = join(sandbox, "state-is-a-file");
  await writeFile(blockedStateHome, "cannot create lock subdirectory");
  process.env.XDG_STATE_HOME = blockedStateHome;

  await assert.rejects(
    renameLogicalId(root, {
      kind: "task",
      epicId: "Demo",
      oldId: "T1",
      newId: "T1A",
    }),
  );
  await assert.rejects(cleanupTombstones(root));
  await assert.rejects(migrateSpecReferences(root));
  await assert.rejects(repairSpecIndex(root));
  assert.equal(
    await readFile(join(root, "workflow/tasks/Demo/P1.task"), "utf8"),
    before,
  );
  await assert.rejects(readFile(join(root, "workflow/spec.index"), "utf8"), {
    code: "ENOENT",
  });
});
