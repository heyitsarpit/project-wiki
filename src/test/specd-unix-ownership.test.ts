import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { lstat, mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConnection, createServer, type Server } from "node:net";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { SpecdClient } from "../specd-client.js";
import {
  resolveSpecdEndpoint,
  specdEndpointForRoot,
} from "../specd-endpoint.js";
import {
  startSpecdServer,
  startSpecdServerWithDependencies,
  type SpecdServerStartupDependencies,
} from "../specd-server.js";

async function createRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "specd-owner-"));
  await populateRepository(root);
  return root;
}

async function populateRepository(root: string): Promise<void> {
  await mkdir(join(root, "specs"), { recursive: true });
  await mkdir(join(root, "workflow", "plans"), { recursive: true });
  await writeFile(
    join(root, "specs", "Origin.spec"),
    [
      "spec Origin",
      "status proposed",
      "basis inferred",
      "location tests",
      "derives_from [@plan.Roadmap.O1]",
      "",
    ].join("\n"),
  );
  await writeFile(join(root, "workflow/spec.index"), "specs/Origin.spec\n");
  await writeFile(
    join(root, "workflow", "plans", "Roadmap.plan"),
    "plan Roadmap\n    title Roadmap\n    goal\n        Keep the workspace connected.\n    outcomes\n        O1 Keep queries current.\n",
  );
}

async function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

interface ExtensionDaemonLaunch {
  readonly child: ChildProcess;
  readonly ready: boolean;
  readonly diagnostic: string;
}

async function launchExtensionDaemon(
  root: string,
): Promise<ExtensionDaemonLaunch> {
  const entrypoint = fileURLToPath(
    new URL("../specd-main.js", import.meta.url),
  );
  const child = spawn(
    process.execPath,
    [entrypoint, "--no-watch", "--extension-child", root],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const lines = createInterface({ input: child.stdout! });
  let diagnostic = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    diagnostic += chunk.toString("utf8");
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGKILL");
      reject(error);
    };
    const finish = (result: ExtensionDaemonLaunch) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      fail(
        new Error(`Extension daemon did not report readiness: ${diagnostic}`),
      );
    }, 10_000);
    lines.once("line", (line) => {
      try {
        assert.equal(JSON.parse(line).ready, true);
        finish({ child, ready: true, diagnostic });
      } catch (error) {
        fail(error);
      }
    });
    child.once("exit", () => finish({ child, ready: false, diagnostic }));
  });
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGTERM");
  await waitForExit(child);
}

async function leaveStaleSocket(address: string): Promise<void> {
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      [
        'import { createServer } from "node:net";',
        "const server = createServer();",
        'server.listen(process.argv[1], () => process.stdout.write("ready\\n"));',
        "setInterval(() => undefined, 1_000);",
      ].join("\n"),
      address,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const lines = createInterface({ input: child.stdout! });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("stale-socket fixture did not start.")),
      5_000,
    );
    lines.once("line", (line) => {
      clearTimeout(timer);
      if (line === "ready") resolve();
      else reject(new Error(`Unexpected stale-socket fixture output: ${line}`));
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`stale-socket fixture exited before ready (${code}).`));
    });
  });
  child.kill("SIGKILL");
  await waitForExit(child);
  assert.ok((await lstat(address)).isSocket());
}

async function listenOnPort(server: Server, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ host: "127.0.0.1", port, exclusive: true });
  });
}

function readReservationLine(port: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    let completed = false;
    let response = "";
    const finish = (line?: string) => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(line);
    };
    const timer = setTimeout(() => finish(), 100);
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      response += chunk;
      const lineEnd = response.indexOf("\n");
      if (lineEnd >= 0) finish(response.slice(0, lineEnd));
      else if (response.length > 128) finish();
    });
    socket.once("error", () => finish());
  });
}

test("extension-owned Unix startup holds one root reservation before cleanup and through daemon lifetime", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  if (process.platform === "win32") return;
  const canonicalRoot = (await resolveSpecdEndpoint(root)).root;

  let held = false;
  let cleanupCalls = 0;
  let releaseCalls = 0;
  let enterCleanup!: () => void;
  let allowCleanup!: () => void;
  const cleanupEntered = new Promise<void>((resolve) => {
    enterCleanup = resolve;
  });
  const cleanupGate = new Promise<void>((resolve) => {
    allowCleanup = resolve;
  });
  const dependencies: SpecdServerStartupDependencies = {
    async acquireUnixLifetimeLock(endpoint) {
      assert.equal(endpoint.root, canonicalRoot);
      if (held) throw new Error("per-root startup reservation is already held");
      held = true;
      return {
        async release() {
          held = false;
          releaseCalls += 1;
        },
      };
    },
    async removeVerifiedStaleSocket() {
      assert.equal(held, true, "cleanup runs under the root reservation");
      cleanupCalls += 1;
      enterCleanup();
      await cleanupGate;
    },
  };

  const firstStart = startSpecdServerWithDependencies(
    root,
    { extensionChild: true, startWatching: false },
    dependencies,
  );
  try {
    await Promise.race([
      cleanupEntered,
      firstStart.then(() => {
        throw new Error("startup bypassed the injected cleanup gate.");
      }),
    ]);
    await assert.rejects(
      startSpecdServerWithDependencies(
        root,
        { extensionChild: true, startWatching: false },
        dependencies,
      ),
      /per-root startup reservation is already held/,
    );
    assert.equal(cleanupCalls, 1, "the competing starter never enters cleanup");
  } finally {
    allowCleanup();
  }

  const server = await firstStart;
  t.after(() => server.close());
  assert.equal(held, true, "the winning daemon retains its reservation");
  assert.equal(releaseCalls, 0);
  await server.close();
  assert.equal(held, false);
  assert.equal(releaseCalls, 1);
});

test("Unix reservation skips unrelated occupied ports and identifies only its endpoint key", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  if (process.platform === "win32") return;

  const endpoint = await resolveSpecdEndpoint(root);
  const userIdentity =
    process.getuid?.().toString() ?? process.env.USERNAME ?? "user";
  const ownerKey = createHash("sha256")
    .update(userIdentity)
    .update("\0")
    .update(endpoint.root)
    .digest("hex");
  const unrelatedOwnerKey = createHash("sha256")
    .update(userIdentity)
    .update("\0")
    .update(`${endpoint.root}-other`)
    .digest("hex");
  const firstPort =
    49_152 + (Number.parseInt(ownerKey.slice(0, 4), 16) % 16_384);
  const unrelatedReservation = createServer((socket) => {
    socket.end(`${unrelatedOwnerKey}\n`);
  });
  await listenOnPort(unrelatedReservation, firstPort);
  t.after(
    () =>
      new Promise<void>((resolve) => {
        unrelatedReservation.close(() => resolve());
      }),
  );

  const server = await startSpecdServer(root, {
    extensionChild: true,
    startWatching: false,
  });
  t.after(() => server.close());

  let observedOwner: string | undefined;
  for (let offset = 0; offset < 16 && observedOwner !== ownerKey; offset += 1) {
    observedOwner = await readReservationLine(
      49_152 + ((firstPort - 49_152 + offset) % 16_384),
    );
  }
  assert.equal(observedOwner, ownerKey);
  assert.match(observedOwner, /^[a-f0-9]{64}$/);
});

test("a live daemon reached through a symlink refuses takeover without changing its socket", async (t) => {
  const root = await createRepository();
  const alias = `${root}-alias`;
  t.after(async () => {
    await rm(alias, { force: true });
    await rm(root, { recursive: true, force: true });
  });
  if (process.platform === "win32") return;
  await symlink(root, alias);

  const server = await startSpecdServer(root, { startWatching: false });
  t.after(() => server.close());
  const endpoint = await specdEndpointForRoot(root);
  assert.equal(await specdEndpointForRoot(alias), endpoint);
  const before = await lstat(endpoint);
  await assert.rejects(
    startSpecdServer(alias, { extensionChild: true, startWatching: false }),
    /owns this repository endpoint/,
  );
  const after = await lstat(endpoint);
  assert.equal(after.dev, before.dev);
  assert.equal(after.ino, before.ino);

  await server.close();
  const restarted = await startSpecdServer(alias, { startWatching: false });
  t.after(() => restarted.close());
  const client = await SpecdClient.connect(root);
  t.after(() => client.close());
  assert.equal((await client.health()).ready, true);
});

test("killing a Unix daemon releases its reservation so the next child can clean the stale socket", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  if (process.platform === "win32") return;
  const endpoint = await specdEndpointForRoot(root);
  t.after(() => rm(endpoint, { force: true }));

  const killedOwner = await launchExtensionDaemon(root);
  assert.equal(killedOwner.ready, true, killedOwner.diagnostic);
  killedOwner.child.kill("SIGKILL");
  await waitForExit(killedOwner.child);
  assert.ok(
    (await lstat(endpoint)).isSocket(),
    "the killed owner leaves a stale path",
  );

  const replacement = await launchExtensionDaemon(root);
  t.after(() => stopChild(replacement.child));
  assert.equal(replacement.ready, true, replacement.diagnostic);
  const client = await SpecdClient.connect(root);
  t.after(() => client.close());
  assert.equal((await client.health()).pid, replacement.child.pid);
});

test("Unix reservation releases after a startup failure", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "specd-owner-failure-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  if (process.platform === "win32") return;
  const root = join(parent, "workspace");
  await writeFile(root, "not a directory\n");

  await assert.rejects(
    startSpecdServer(root, { extensionChild: true, startWatching: false }),
  );
  await rm(root);
  await mkdir(root);
  await populateRepository(root);

  const server = await startSpecdServer(root, {
    extensionChild: true,
    startWatching: false,
  });
  t.after(() => server.close());
  const client = await SpecdClient.connect(root);
  t.after(() => client.close());
  assert.equal(client.endpoint, server.endpoint);
});

test("concurrent extension child processes leave one reachable winner after stale Unix socket cleanup", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  if (process.platform === "win32") return;
  const endpoint = await specdEndpointForRoot(root);
  t.after(() => rm(endpoint, { force: true }));
  await leaveStaleSocket(endpoint);

  const starts = await Promise.all(
    Array.from({ length: 2 }, () => launchExtensionDaemon(root)),
  );
  t.after(async () => Promise.all(starts.map(({ child }) => stopChild(child))));
  const winners = starts.filter((start) => start.ready);
  assert.equal(
    winners.length,
    1,
    "only one extension child may own the endpoint after stale-socket cleanup",
  );

  assert.ok((await lstat(endpoint)).isSocket());
  const client = await SpecdClient.connect(root);
  t.after(() => client.close());
  const health = await client.health();
  assert.equal(health.ready, true);
  assert.equal(health.pid, winners[0]!.child.pid);
});
