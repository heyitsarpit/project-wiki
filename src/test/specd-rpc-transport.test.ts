import assert from "node:assert/strict";
import { connect as connectSocket, createServer } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import test from "node:test";

import { checkRepositoryWithDiscovery } from "../checked-repository.js";
import { WorkflowWorkspace } from "../workflow-workspace.js";
import {
  SPEC_D_BATCH_FALLBACK_BYTES_PER_ITEM,
  SPEC_D_MAX_FRAME_BYTES,
  SPEC_D_PROTOCOL_VERSION,
} from "../specd-protocol.js";
import { SpecdClient } from "../specd-client.js";
import { specdEndpointForRoot } from "../specd-endpoint.js";
import { startSpecdServer } from "../specd-server.js";
import { workflowApplicationService } from "../workflow-application.js";

test("daemon query projection reconciles invalidating edits and retains query errors", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await startSpecdServer(root, { startWatching: false });
  t.after(() => server.close());
  const client = await SpecdClient.connect(root);
  t.after(() => client.close());
  const request = {
    version: 1,
    op: "query.list",
    root: client.root,
    input: { kind: "task" },
  } as const;
  assert.deepEqual(
    await client.query(request),
    await workflowApplicationService.execute(request),
  );
  const initialVersion = client.workspaceVersion!;

  await writeFile(join(root, "wiki", "plans", "Roadmap.plan"), planText("O2"));
  const fresh = await workflowApplicationService.execute(request);
  assert.equal(fresh.ok, false);
  const invalid = await client.query(request);
  assert.deepEqual(invalid, fresh);
  assert.ok(client.workspaceVersion! > initialVersion);
  assert.deepEqual(
    server.workspace.getCheckedRepositorySnapshot().result,
    server.workspace.snapshot.result,
  );

  await writeFile(join(root, "wiki", "plans", "Roadmap.plan"), planText("O1"));
  assert.deepEqual(
    await client.query(request),
    await workflowApplicationService.execute(request),
  );
  for (const query of [
    {
      version: 1,
      op: "query.show",
      root: client.root,
      input: { reference: "@task.Build.T1", tree: true },
    },
    {
      version: 1,
      op: "query.show",
      root: client.root,
      input: { reference: "@task.Build.T999" },
    },
    {
      version: 1,
      op: "query.next",
      root: client.root,
      input: { epic: "Build" },
    },
    {
      version: 1,
      op: "query.list",
      root: client.root,
      input: { kind: "epic", ready: true },
    },
  ] as const) {
    assert.deepEqual(
      await client.query(query),
      await workflowApplicationService.execute(query),
    );
  }
});

const planText = (id: "O1" | "O2") =>
  `plan Roadmap\n    title Roadmap\n    goal\n        Keep the workspace connected.\n    outcomes\n        ${id} Keep queries current.\n`;
const originText = [
  "spec Origin",
  "status proposed",
  "basis inferred",
  "location tests",
  "derives_from [@plan.Roadmap.O1]",
  "",
].join("\n");

async function createRepository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "specd-rpc-"));
  await mkdir(join(root, "wiki", "specs"), { recursive: true });
  await mkdir(join(root, "wiki", "plans"), { recursive: true });
  await writeFile(join(root, "wiki", "specs", "Origin.spec"), originText);
  await writeFile(join(root, "wiki", "plans", "Roadmap.plan"), planText("O1"));
  await mkdir(join(root, "wiki", "tasks", "Build"), { recursive: true });
  await writeFile(
    join(root, "wiki", "tasks", "Build", "epic.task"),
    "epic Build\n    title Build workflow\n    status active\n    blocked_by []\n",
  );
  await writeFile(
    join(root, "wiki", "tasks", "Build", "P1.task"),
    "phase P1\n    title First phase\n    tasks\n        T1\n            title First task\n            status open\n            priority high\n",
  );
  return root;
}

async function launchDaemon(root: string): Promise<ChildProcess> {
  const entrypoint = fileURLToPath(
    new URL("../specd-main.js", import.meta.url),
  );
  const child = spawn(process.execPath, [entrypoint, root], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout! });
  let stderr = "";
  child.stderr?.on(
    "data",
    (chunk: Buffer) => (stderr += chunk.toString("utf8")),
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("specd process did not report ready.")),
      10_000,
    );
    lines.once("line", (line) => {
      clearTimeout(timer);
      try {
        assert.equal(JSON.parse(line).ready, true);
        resolve();
      } catch (error) {
        reject(error);
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`specd exited before ready (${code}): ${stderr}`));
    });
  });
  return child;
}

async function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

test("specd endpoint canonicalizes aliases and is stable for one repository", async (t) => {
  const root = await createRepository();
  const alias = `${root}-alias`;
  t.after(async () => {
    await rm(alias, { force: true });
    await rm(root, { recursive: true, force: true });
  });
  if (process.platform === "win32") {
    assert.equal(
      await specdEndpointForRoot(root),
      await specdEndpointForRoot(root),
    );
    return;
  }
  await symlink(root, alias);

  assert.equal(
    await specdEndpointForRoot(alias),
    await specdEndpointForRoot(await realpath(root)),
  );
  assert.equal(
    await specdEndpointForRoot(root),
    await specdEndpointForRoot(root),
  );
});

test("specd client rejects a live v1 daemon without editor methods", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  const canonicalRoot = await realpath(root);
  const endpoint = await specdEndpointForRoot(root);
  const legacySockets: import("node:net").Socket[] = [];
  const legacy = createServer((socket) => {
    legacySockets.push(socket);
    let content = "";
    socket.on("data", (chunk: Buffer) => {
      content += chunk.toString("utf8");
      const newline = content.indexOf("\n");
      if (newline < 0) return;
      const request = JSON.parse(content.slice(0, newline)) as {
        readonly id: number;
      };
      const workspaceVersion = 1;
      socket.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: request.id,
          protocolVersion: SPEC_D_PROTOCOL_VERSION,
          workspaceVersion,
          result: {
            workspaceVersion,
            data: {
              protocolVersion: SPEC_D_PROTOCOL_VERSION,
              root: canonicalRoot,
              methods: ["check", "health"],
            },
          },
        })}\n`,
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    legacy.once("error", reject);
    legacy.listen(endpoint, resolve);
  });
  t.after(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of legacySockets) socket.destroy();
        legacy.close(() => resolve());
      }),
  );

  await assert.rejects(SpecdClient.connect(root), /editor RPC methods/);
});

test("specd preserves an unexplained filesystem entry at its socket endpoint", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  if (process.platform === "win32") return;
  const endpoint = await specdEndpointForRoot(root);
  t.after(() => rm(endpoint, { force: true }));
  await writeFile(endpoint, "preserve this path\n");
  await assert.rejects(
    startSpecdServer(root),
    /not a verified owned Unix socket; preserving it/,
  );
  assert.equal(await readFile(endpoint, "utf8"), "preserve this path\n");
});

test("specd serves workspace queries, file notifications, and full check parity", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = await startSpecdServer(root, { startWatching: true });
  t.after(() => server.close());
  const client = await SpecdClient.connect(root);
  t.after(() => client.close());
  const referenceWorkspace = await WorkflowWorkspace.open(root);
  t.after(() => referenceWorkspace.close());

  const initial = await client.health();
  assert.equal(initial.protocolVersion, SPEC_D_PROTOCOL_VERSION);
  assert.equal(initial.watching, true);
  assert.equal(initial.workspaceVersion, 1);
  const taskStatus = await client.status({ target: "@task.Build.T1" });
  assert.equal(taskStatus.kind, "task");
  if (taskStatus.kind !== "task") assert.fail("Expected task status.");
  assert.deepEqual(
    {
      kind: taskStatus.kind,
      status: taskStatus.status,
      ready: taskStatus.ready,
    },
    { kind: "task", status: "open", ready: true },
  );
  assert.deepEqual(
    await client.check(),
    (await checkRepositoryWithDiscovery(root)).result,
  );
  assert.deepEqual(
    await client.references(),
    referenceWorkspace.snapshot.references,
  );
  assert.deepEqual(await client.graph(), referenceWorkspace.snapshot.graph);
  assert.equal(
    (await client.references({ sourcePath: "wiki/specs/Origin.spec" }))[0]
      ?.target,
    "@plan.Roadmap.O1",
  );
  const definition = await client.definition({
    path: "wiki/specs/Origin.spec",
    position: {
      line: 4,
      character: originText.split("\n")[4]!.indexOf("@plan.Roadmap.O1") + 2,
    },
  });
  assert.equal(definition?.path, "wiki/plans/Roadmap.plan");
  assert.equal(definition?.line, 6);
  assert.equal(definition?.startCharacter, 8);

  // Only records-folder sources are candidates, so a root README.md never changes the workspace.
  await writeFile(join(root, "README.md"), "workspace note\n");
  await client.notifyFilesCreated(["README.md"]);
  assert.equal((await client.health()).workspaceVersion, 1);

  const notePath = join(root, "wiki", "specs", "Note.spec");
  await writeFile(
    notePath,
    "spec Note\nstatus proposed\nbasis inferred\nlocation tests\n",
  );
  await client.notifyFilesCreated(["wiki/specs/Note.spec"]);
  assert.equal((await client.health()).workspaceVersion, 2);

  await writeFile(join(root, "wiki", "plans", "Roadmap.plan"), planText("O2"));
  await client.notifyFilesChanged(["wiki/plans/Roadmap.plan"]);
  assert.equal((await client.health()).workspaceVersion, 3);
  assert.ok((await client.check()).diagnostics.length > 0);

  await rm(notePath);
  await client.notifyFilesDeleted(["wiki/specs/Note.spec"]);
  assert.equal((await client.health()).workspaceVersion, 4);
  await rm(join(root, "README.md"));
  await client.notifyFilesDeleted(["README.md"]);
  assert.equal((await client.health()).workspaceVersion, 4);
});

test("editor overlays are versioned per connection and never alter disk checks", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  const origin = [
    "spec Origin",
    "status proposed",
    "basis inferred",
    "location tests",
    "requirements",
    "    R2",
    "        source the origin requirement",
    "        must retain the target reference",
    "        supersedes [@spec.Target.R1]",
    "coverage",
    "    @R2   proven_by [@spec.Target.T1]",
    "",
  ].join("\n");
  const target = [
    "spec Target",
    "status accepted",
    "basis observed",
    "location tests",
    "requirements",
    "    R1",
    "        source the target requirement",
    "        must satisfy the target requirement",
    "tests",
    "    T1 the target proof",
    "coverage",
    "    @R1   proven_by [@T1]",
    "",
  ].join("\n");
  await writeFile(join(root, "wiki", "specs", "Origin.spec"), origin);
  await writeFile(join(root, "wiki", "specs", "Target.spec"), target);

  const server = await startSpecdServer(root, { startWatching: false });
  t.after(() => server.close());
  const first = await SpecdClient.connect(root);
  const second = await SpecdClient.connect(root);
  t.after(() => Promise.all([first.close(), second.close()]));
  const diskBaseline = await first.check();

  await first.openEditorDocument({
    path: "wiki/plans/Roadmap.plan",
    version: 10,
    text: "not a plan\n",
  });
  const unsavedAnalysis = await first.editorAnalysis({
    path: "wiki/plans/Roadmap.plan",
    version: 10,
  });
  assert.equal(unsavedAnalysis.documentVersion, 10);
  assert.ok(unsavedAnalysis.diagnostics.length > 0);
  const isolatedAnalysis = await second.editorAnalysis({
    path: "wiki/plans/Roadmap.plan",
  });
  assert.equal(isolatedAnalysis.documentVersion, null);
  assert.equal(isolatedAnalysis.diagnostics.length, 0);
  await first.changeEditorDocument({
    path: "wiki/plans/Roadmap.plan",
    version: 11,
    text: planText("O2"),
  });
  assert.equal(
    (
      await first.editorAnalysis({
        path: "wiki/plans/Roadmap.plan",
        version: 11,
      })
    ).diagnostics.length,
    0,
  );
  await assert.rejects(
    first.editorAnalysis({ path: "wiki/plans/Roadmap.plan", version: 10 }),
    /stale document version/,
  );

  await first.openEditorDocument({
    path: "wiki/specs/Target.spec",
    version: 4,
    text: target.replace("spec Target", "spec Renamed"),
  });
  const position = { line: 8, character: 27 };
  assert.equal(
    await first.editorDefinition({
      path: "wiki/specs/Origin.spec",
      position,
    }),
    undefined,
    "the first connection resolves against its unsaved Target.spec",
  );
  assert.equal(
    (
      await second.editorDefinition({
        path: "wiki/specs/Origin.spec",
        position,
      })
    )?.target.path,
    "wiki/specs/Target.spec",
    "the second connection still resolves against the disk Target.spec",
  );

  await first.reconnect();
  assert.equal(
    await first.editorDefinition({ path: "wiki/specs/Origin.spec", position }),
    undefined,
    "a reconnect replays this connection's unsaved overlays",
  );
  await first.closeEditorDocument({
    path: "wiki/specs/Target.spec",
    version: 4,
  });
  assert.equal(
    (await first.editorDefinition({ path: "wiki/specs/Origin.spec", position }))
      ?.target.path,
    "wiki/specs/Target.spec",
    "closing the overlay restores the disk Spec",
  );

  assert.equal(
    JSON.stringify(await first.check()),
    JSON.stringify(diskBaseline),
    "CLI-style checks remain disk-only",
  );
  assert.deepEqual(await second.check(), diskBaseline);
});

test("concurrent daemon starts preserve the winning endpoint and reconnect after restart", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  const starts = await Promise.allSettled([
    startSpecdServer(root),
    startSpecdServer(root),
  ]);
  const servers = starts.flatMap((item) =>
    item.status === "fulfilled" ? [item.value] : [],
  );
  t.after(async () => Promise.all(servers.map((server) => server.close())));
  assert.equal(servers.length, 1);

  const client = await SpecdClient.connect(root);
  t.after(() => client.close());
  assert.equal((await client.health()).ready, true);
  await servers[0]!.close();
  await assert.rejects(
    client.reconnect(),
    /Unable to connect to specd after 4 attempts/,
  );
  const restarted = await startSpecdServer(root);
  t.after(() => restarted.close());
  await client.reconnect();
  assert.equal((await client.health()).workspaceVersion, 1);
});

test("simultaneous packaged extension starts keep one daemon endpoint owner", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  const starts = await Promise.allSettled([
    startSpecdServer(root, { extensionChild: true, startWatching: false }),
    startSpecdServer(root, { extensionChild: true, startWatching: false }),
  ]);
  const servers = starts.flatMap((start) =>
    start.status === "fulfilled" ? [start.value] : [],
  );
  assert.equal(
    servers.length,
    1,
    "only one extension child binds the endpoint",
  );
  const server = servers[0]!;
  t.after(() => server.close());
  assert.equal(
    starts.filter((start) => start.status === "rejected").length,
    1,
    "the competing start reports the existing owner",
  );
  const client = await SpecdClient.connect(root);
  t.after(() => client.close());
  assert.equal((await client.health()).pid, process.pid);
});

test("standalone daemon process shuts down and restarts with a fresh workspace", async (t) => {
  const root = await createRepository();
  t.after(() => rm(root, { recursive: true, force: true }));
  let child: ChildProcess | undefined;
  let client: SpecdClient | undefined;
  t.after(async () => {
    await client?.close();
    if (child && child.exitCode === null) child.kill("SIGTERM");
    if (child) await waitForExit(child);
  });

  for (let restart = 0; restart < 2; restart += 1) {
    child = await launchDaemon(root);
    client = await SpecdClient.connect(root);
    assert.equal((await client.health()).workspaceVersion, 1);
    const shutdownStarted = Date.now();
    await client.shutdown();
    await waitForExit(child);
    assert.ok(
      Date.now() - shutdownStarted < 1_500,
      "graceful shutdown does not wait for the drain deadline",
    );
    client = undefined;
  }
});

test("an exited owner client cannot shut down a replacement daemon", async (t) => {
  const root = await createRepository();
  let originalChild: ChildProcess | undefined;
  let replacementChild: ChildProcess | undefined;
  let ownerClient: SpecdClient | undefined;
  let disconnectedOwnerClient: SpecdClient | undefined;
  let replacementClient: SpecdClient | undefined;
  t.after(async () => {
    await ownerClient?.close();
    await disconnectedOwnerClient?.close();
    await replacementClient?.close();
    for (const child of [originalChild, replacementChild]) {
      if (child && child.exitCode === null && child.signalCode === null)
        child.kill("SIGTERM");
      if (child) await waitForExit(child);
    }
    await rm(root, { recursive: true, force: true });
  });

  originalChild = await launchDaemon(root);
  ownerClient = await SpecdClient.connect(root);
  disconnectedOwnerClient = await SpecdClient.connect(root);
  const originalPid = (await ownerClient.health()).pid;
  originalChild.kill("SIGTERM");
  await waitForExit(originalChild);

  replacementChild = await launchDaemon(root);
  replacementClient = await SpecdClient.connect(root);
  const replacementPid = (await replacementClient.health()).pid;
  assert.notEqual(replacementPid, originalPid);

  assert.equal((await ownerClient.health()).pid, replacementPid);
  assert.equal(await ownerClient.shutdownIfConnected(originalPid), false);
  assert.equal(
    await disconnectedOwnerClient.shutdownIfConnected(originalPid),
    false,
    "an exited original connection is not reconnected for shutdown",
  );
  assert.equal((await replacementClient.health()).pid, replacementPid);
  assert.equal(
    (await ownerClient.health()).pid,
    replacementPid,
    "a live replacement daemon remains available after guarded shutdowns",
  );
});

test(
  "specd rejects unsupported protocol versions and oversized frames",
  { timeout: 60_000 },
  async (t) => {
    const root = await createRepository();
    t.after(() => rm(root, { recursive: true, force: true }));
    const server = await startSpecdServer(root);
    t.after(() => server.close());
    const endpoint = await specdEndpointForRoot(root);
    const socket = connectSocket(endpoint);
    t.after(() => socket.destroy());
    const response = new Promise<string>((resolve, reject) => {
      let content = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        content += chunk;
        if (content.includes("\n")) resolve(content.split("\n", 1)[0]!);
      });
      socket.once("error", reject);
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    socket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        protocolVersion: SPEC_D_PROTOCOL_VERSION + 1,
        params: {},
      })}\n`,
    );
    const parsed = JSON.parse(await response) as { error?: { code?: number } };
    assert.equal(parsed.error?.code, -32002);

    const nullIdSocket = connectSocket(endpoint);
    t.after(() => nullIdSocket.destroy());
    await new Promise<void>((resolve, reject) => {
      nullIdSocket.once("connect", resolve);
      nullIdSocket.once("error", reject);
    });
    nullIdSocket.setEncoding("utf8");
    const readLine = (label = "response") =>
      new Promise<string>((resolve, reject) => {
        let content = "";
        let timer: ReturnType<typeof setTimeout>;
        const cleanup = () => {
          clearTimeout(timer);
          nullIdSocket.off("data", onData);
          nullIdSocket.off("error", onError);
        };
        const onError = (error: Error) => {
          cleanup();
          reject(error);
        };
        const onData = (chunk: string) => {
          content += chunk;
          const newline = content.indexOf("\n");
          if (newline < 0) return;
          cleanup();
          resolve(content.slice(0, newline));
        };
        timer = setTimeout(() => {
          cleanup();
          reject(new Error(`Timed out waiting for ${label}.`));
        }, 15_000);
        nullIdSocket.on("data", onData);
        nullIdSocket.once("error", onError);
      });
    nullIdSocket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        method: "initialize",
        protocolVersion: SPEC_D_PROTOCOL_VERSION,
        params: { protocolVersion: SPEC_D_PROTOCOL_VERSION },
      })}\n`,
    );
    const initializeResponse = JSON.parse(await readLine()) as {
      readonly id: unknown;
      readonly result?: { readonly data?: { readonly methods?: string[] } };
    };
    assert.equal(initializeResponse.id, null);
    assert.ok(initializeResponse.result?.data?.methods?.includes("shutdown"));

    const oversizedSingleId = "x".repeat(SPEC_D_MAX_FRAME_BYTES - 120);
    const oversizedSingleRequest = JSON.stringify({
      jsonrpc: "2.0",
      id: oversizedSingleId,
      method: "unknown-method",
      protocolVersion: SPEC_D_PROTOCOL_VERSION,
    });
    assert.ok(
      Buffer.byteLength(oversizedSingleRequest + "\n") <=
        SPEC_D_MAX_FRAME_BYTES,
    );
    nullIdSocket.write(oversizedSingleRequest + "\n");
    const oversizedSingleResponse = await readLine("oversized single ID");
    assert.ok(
      Buffer.byteLength(oversizedSingleResponse + "\n") <=
        SPEC_D_MAX_FRAME_BYTES,
    );
    const oversizedSingleError = JSON.parse(oversizedSingleResponse) as {
      readonly id: unknown;
      readonly error?: { readonly code?: number };
    };
    assert.equal(oversizedSingleError.id, null);
    assert.equal(oversizedSingleError.error?.code, -32600);

    const oversizedInvalidRequest = JSON.stringify({
      jsonrpc: "2.0",
      id: oversizedSingleId,
      method: 7,
      protocolVersion: SPEC_D_PROTOCOL_VERSION,
    });
    assert.ok(
      Buffer.byteLength(oversizedInvalidRequest + "\n") <=
        SPEC_D_MAX_FRAME_BYTES,
    );
    nullIdSocket.write(oversizedInvalidRequest + "\n");
    const oversizedInvalidResponse = await readLine(
      "oversized ID on invalid request",
    );
    assert.ok(
      Buffer.byteLength(oversizedInvalidResponse + "\n") <=
        SPEC_D_MAX_FRAME_BYTES,
    );
    const oversizedInvalidError = JSON.parse(oversizedInvalidResponse) as {
      readonly id: unknown;
      readonly error?: { readonly code?: number };
    };
    assert.equal(oversizedInvalidError.id, null);
    assert.equal(oversizedInvalidError.error?.code, -32600);

    const largeMethod = "m".repeat(SPEC_D_MAX_FRAME_BYTES - 100);
    const largeMethodRequest = JSON.stringify({
      jsonrpc: "2.0",
      id: "large-method",
      method: largeMethod,
      protocolVersion: SPEC_D_PROTOCOL_VERSION,
    });
    assert.ok(
      Buffer.byteLength(largeMethodRequest + "\n") <= SPEC_D_MAX_FRAME_BYTES,
    );
    nullIdSocket.write(largeMethodRequest + "\n");
    const largeMethodResponse = await readLine("large method fallback");
    assert.ok(
      Buffer.byteLength(largeMethodResponse + "\n") <= SPEC_D_MAX_FRAME_BYTES,
    );
    const largeMethodError = JSON.parse(largeMethodResponse) as {
      readonly id: unknown;
      readonly error?: { readonly code?: number };
    };
    assert.equal(largeMethodError.id, "large-method");
    assert.equal(largeMethodError.error?.code, -32603);

    nullIdSocket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1e308,
        method: "health",
        protocolVersion: SPEC_D_PROTOCOL_VERSION,
      })}\n`,
    );
    assert.equal(JSON.parse(await readLine()).id, 1e308);
    nullIdSocket.write(
      `${JSON.stringify([
        {
          jsonrpc: "2.0",
          id: 1,
          method: "health",
          protocolVersion: SPEC_D_PROTOCOL_VERSION,
        },
        {
          jsonrpc: "2.0",
          method: "files/changed",
          protocolVersion: SPEC_D_PROTOCOL_VERSION,
          params: { paths: [] },
        },
        {
          jsonrpc: "2.0",
          id: "unknown",
          method: "unknown-method",
          protocolVersion: SPEC_D_PROTOCOL_VERSION,
        },
        17,
      ])}\n`,
    );
    const mixedBatch = JSON.parse(await readLine()) as Array<{
      readonly id: number | string | null;
      readonly error?: { readonly code?: number };
    }>;
    assert.deepEqual(
      mixedBatch.map(({ id }) => id),
      [1, "unknown", null],
    );
    assert.equal(mixedBatch[1]?.error?.code, -32601);
    assert.equal(mixedBatch[2]?.error?.code, -32600);

    nullIdSocket.write(
      `${JSON.stringify([
        {
          jsonrpc: "2.0",
          method: "files/changed",
          protocolVersion: SPEC_D_PROTOCOL_VERSION,
          params: { paths: [] },
        },
        {
          jsonrpc: "2.0",
          method: "files/deleted",
          protocolVersion: SPEC_D_PROTOCOL_VERSION,
          params: { paths: [] },
        },
      ])}\n${JSON.stringify({
        jsonrpc: "2.0",
        id: 8,
        method: "health",
        protocolVersion: SPEC_D_PROTOCOL_VERSION,
      })}\n`,
    );
    assert.equal(JSON.parse(await readLine()).id, 8);

    nullIdSocket.write("[]\n");
    const emptyBatch = JSON.parse(await readLine()) as {
      readonly id: unknown;
      readonly error?: { readonly code?: number };
    };
    assert.equal(emptyBatch.id, null);
    assert.equal(emptyBatch.error?.code, -32600);

    const oversizedBatchItemCount = 1_024;
    const fallbackIdBudget =
      SPEC_D_MAX_FRAME_BYTES -
      oversizedBatchItemCount * SPEC_D_BATCH_FALLBACK_BYTES_PER_ITEM;
    const idSuffixes = Array.from(
      { length: oversizedBatchItemCount },
      (_, index) => `-${index}`,
    );
    const suffixBytes = idSuffixes.reduce(
      (total, suffix) => total + Buffer.byteLength(JSON.stringify(suffix)),
      0,
    );
    const idPrefix = "x".repeat(
      Math.floor((fallbackIdBudget - suffixBytes) / oversizedBatchItemCount),
    );
    const oversizedResultIds = idSuffixes.map(
      (suffix) => `${idPrefix}${suffix}`,
    );
    const oversizedResultBatch = JSON.stringify(
      oversizedResultIds.map((id) => ({
        jsonrpc: "2.0",
        id,
        method: "graph",
        protocolVersion: SPEC_D_PROTOCOL_VERSION,
      })),
    );
    assert.ok(
      Buffer.byteLength(oversizedResultBatch + "\n") <= SPEC_D_MAX_FRAME_BYTES,
    );
    nullIdSocket.write(oversizedResultBatch + "\n");
    const oversizedBatchFallback = JSON.parse(await readLine()) as Array<{
      readonly id: string;
      readonly error?: { readonly code?: number };
    }>;
    assert.ok(
      Buffer.byteLength(`${JSON.stringify(oversizedBatchFallback)}\n`) <=
        SPEC_D_MAX_FRAME_BYTES,
    );
    assert.deepEqual(
      oversizedBatchFallback.map(({ id }) => id),
      oversizedResultIds,
    );
    assert.ok(
      oversizedBatchFallback.every(({ error }) => error?.code === -32603),
    );

    nullIdSocket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: "unknown",
        method: "unknown-method",
        protocolVersion: SPEC_D_PROTOCOL_VERSION,
      })}\n`,
    );
    const unknownMethod = JSON.parse(await readLine()) as {
      error?: { code?: number };
    };
    assert.equal(unknownMethod.error?.code, -32601);
    nullIdSocket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "references",
        protocolVersion: SPEC_D_PROTOCOL_VERSION,
        params: [],
      })}\n`,
    );
    const invalidParams = JSON.parse(await readLine()) as {
      error?: { code?: number };
    };
    assert.equal(invalidParams.error?.code, -32602);
    nullIdSocket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "references",
        protocolVersion: SPEC_D_PROTOCOL_VERSION,
        params: { sourcePath: 1 },
      })}\n`,
    );
    const invalidMethodParams = JSON.parse(await readLine()) as {
      error?: { code?: number };
    };
    assert.equal(invalidMethodParams.error?.code, -32602);
    nullIdSocket.write("{invalid json}\n");
    const parseError = JSON.parse(await readLine()) as {
      readonly id?: unknown;
      readonly error?: { readonly code?: number };
    };
    assert.equal(parseError.id, null);
    assert.equal(parseError.error?.code, -32700);
    nullIdSocket.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "files/changed",
        protocolVersion: SPEC_D_PROTOCOL_VERSION,
        params: { paths: [] },
      })}\n${JSON.stringify({
        jsonrpc: "2.0",
        id: 8,
        method: "health",
        protocolVersion: SPEC_D_PROTOCOL_VERSION,
      })}\n`,
    );
    assert.equal(JSON.parse(await readLine()).id, 8);

    const truncated = connectSocket(endpoint);
    t.after(() => truncated.destroy());
    truncated.setEncoding("utf8");
    const truncatedResponse = new Promise<string>((resolve, reject) => {
      let content = "";
      const timer = setTimeout(
        () =>
          reject(new Error("Timed out waiting for truncated-frame handling.")),
        5_000,
      );
      truncated.on("data", (chunk) => {
        content += chunk;
        const newline = content.indexOf("\n");
        if (newline >= 0) {
          clearTimeout(timer);
          resolve(content.slice(0, newline));
        }
      });
      truncated.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    await new Promise<void>((resolve, reject) => {
      truncated.once("connect", resolve);
      truncated.once("error", reject);
    });
    truncated.end('{"jsonrpc":"2.0"');
    const truncatedError = JSON.parse(await truncatedResponse) as {
      readonly error?: { readonly code?: number };
    };
    assert.equal(truncatedError.error?.code, -32700);

    const oversized = connectSocket(endpoint);
    t.after(() => oversized.destroy());
    await new Promise<void>((resolve, reject) => {
      oversized.once("connect", resolve);
      oversized.once("error", reject);
    });
    oversized.write(`${"x".repeat(SPEC_D_MAX_FRAME_BYTES + 32)}\n`);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error("Timed out waiting for oversized-frame disconnect."),
          ),
        5_000,
      );
      oversized.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  },
);
