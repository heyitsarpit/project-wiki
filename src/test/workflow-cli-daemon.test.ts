import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { SPEC_D_PROTOCOL_VERSION } from "../specd-protocol.js";
import { specdEndpointForRoot } from "../specd-endpoint.js";
import { startSpecdServer } from "../specd-server.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

function invoke(
  args: readonly string[],
  root: string,
  stateHome: string,
): Promise<{
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, XDG_STATE_HOME: stateHome },
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on(
    "data",
    (chunk: Buffer) => (stdout += chunk.toString("utf8")),
  );
  child.stderr?.on(
    "data",
    (chunk: Buffer) => (stderr += chunk.toString("utf8")),
  );
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("workflow check uses a compatible specd check result", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-cli-specd-rpc-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "spec.index"), "", "utf8");
  const canonicalRoot = await realpath(root);
  const endpoint = await specdEndpointForRoot(root);
  const methods: string[] = [];
  const diagnostic = {
    filePath: "spec.index",
    line: 41,
    code: "SPEC_DAEMON_SENTINEL",
    message: "Returned by the connected daemon.",
  };
  const server = createServer((socket) => {
    let pending = "";
    socket.on("data", (chunk: Buffer) => {
      pending += chunk.toString("utf8");
      while (true) {
        const newline = pending.indexOf("\n");
        if (newline < 0) break;
        const frame = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        const request = JSON.parse(frame) as {
          id: number;
          method: string;
        };
        methods.push(request.method);
        const data =
          request.method === "initialize"
            ? {
                protocolVersion: SPEC_D_PROTOCOL_VERSION,
                root: canonicalRoot,
                methods: ["check", "health"],
              }
            : request.method === "health"
              ? {
                  ready: true,
                  root: canonicalRoot,
                  protocolVersion: SPEC_D_PROTOCOL_VERSION,
                  watching: true,
                }
              : { ok: false, diagnostics: [diagnostic] };
        socket.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: request.id,
            protocolVersion: SPEC_D_PROTOCOL_VERSION,
            workspaceVersion: 1,
            result: { workspaceVersion: 1, data },
          })}\n`,
        );
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => resolve());
  });
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  );

  const result = await invoke(
    ["check", "--root", root, "--json"],
    root,
    join(sandbox, "state"),
  );
  assert.deepEqual(methods, ["initialize", "health", "check"], result.stderr);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(
    result.stdout,
    `${JSON.stringify({
      ok: false,
      command: "check",
      root: resolve(root),
      diagnostics: [diagnostic],
    })}\n`,
  );
  assert.equal(result.stderr, "");

  methods.length = 0;
  for (const [args, status] of [
    [["--help"], 0],
    [["--version"], 0],
    [["check", "--help"], 0],
    [["query", "list", "--help"], 0],
    [["init"], 2],
  ] as const) {
    const invocation = await invoke(args, root, join(sandbox, "state"));
    assert.equal(invocation.status, status, args.join(" "));
  }
  assert.deepEqual(
    methods,
    [],
    "help, version, and init do not connect to specd",
  );
});

test("workflow check falls back for a running daemon without a watcher", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-cli-specd-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  const specs = join(root, "specs");
  await mkdir(specs, { recursive: true });
  await writeFile(
    join(specs, "ActorLeaseDisposal.spec"),
    await readFile(
      new URL(
        "../../test/fixtures/expected/actor-lifecycle.spec",
        import.meta.url,
      ),
      "utf8",
    ),
    "utf8",
  );
  await writeFile(root + "/spec.index", "specs/ActorLeaseDisposal.spec\n");

  const runCheck = () =>
    invoke(["check", "--root", root, "--json"], root, join(sandbox, "state"));

  const oneShot = await runCheck();
  assert.equal(oneShot.status, 0, `${oneShot.stderr}${oneShot.stdout}`);
  assert.equal(oneShot.stderr, "");

  const server = await startSpecdServer(root, { startWatching: false });
  t.after(() => server.close());
  await writeFile(join(root, "spec.index"), "specs/Missing.spec\n", "utf8");

  const oneShotAfterEdit = await runCheck();
  assert.equal(oneShotAfterEdit.status, 1, oneShotAfterEdit.stderr);
  assert.match(oneShotAfterEdit.stdout, /SPEC_INDEX_STALE/);

  const withNoWatchDaemon = await runCheck();
  assert.equal(withNoWatchDaemon.status, oneShotAfterEdit.status);
  assert.equal(withNoWatchDaemon.stdout, oneShotAfterEdit.stdout);
  assert.equal(withNoWatchDaemon.stderr, oneShotAfterEdit.stderr);
});

test("workflow check reconciles an immediate spec.index edit before replying", async (t) => {
  const sandbox = await mkdtemp(
    join(tmpdir(), "workflow-cli-specd-index-refresh-"),
  );
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(join(root, "spec.index"), "", "utf8");
  const server = await startSpecdServer(root, {
    startWatching: true,
    workspaceOptions: { watchDebounceMs: 60_000 },
  });
  t.after(() => server.close());
  assert.ok(server.workspace.activeWatcherCount > 0);

  await writeFile(join(root, "spec.index"), "specs/Missing.spec\n", "utf8");
  const daemon = await invoke(
    ["check", "--root", root, "--json"],
    root,
    join(sandbox, "state"),
  );
  assert.equal(daemon.status, 1, daemon.stderr);
  assert.match(daemon.stdout, /SPEC_INDEX_STALE/);
  assert.equal(server.workspace.snapshot.result.ok, false);

  await server.close();
  const oneShot = await invoke(
    ["check", "--root", root, "--json"],
    root,
    join(sandbox, "state"),
  );
  assert.equal(daemon.status, oneShot.status);
  assert.equal(daemon.stdout, oneShot.stdout);
  assert.equal(daemon.stderr, oneShot.stderr);
});

test("workflow check reconciles an immediate external spec edit before replying", async (t) => {
  const sandbox = await mkdtemp(
    join(tmpdir(), "workflow-cli-specd-spec-refresh-"),
  );
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  const specPath = join(root, "specs", "ActorLeaseDisposal.spec");
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(
    specPath,
    await readFile(
      new URL(
        "../../test/fixtures/expected/actor-lifecycle.spec",
        import.meta.url,
      ),
      "utf8",
    ),
    "utf8",
  );
  await writeFile(join(root, "spec.index"), "specs/ActorLeaseDisposal.spec\n");
  const server = await startSpecdServer(root, {
    startWatching: true,
    workspaceOptions: { watchDebounceMs: 60_000 },
  });
  t.after(() => server.close());
  assert.ok(server.workspace.activeWatcherCount > 0);

  await writeFile(specPath, "not a valid specification\n", "utf8");
  const daemon = await invoke(
    ["check", "--root", root, "--json"],
    root,
    join(sandbox, "state"),
  );
  assert.equal(daemon.status, 1, daemon.stderr);
  assert.equal(JSON.parse(daemon.stdout).ok, false);
  assert.equal(server.workspace.snapshot.result.ok, false);

  await server.close();
  const oneShot = await invoke(
    ["check", "--root", root, "--json"],
    root,
    join(sandbox, "state"),
  );
  assert.equal(daemon.status, oneShot.status);
  assert.equal(daemon.stdout, oneShot.stdout);
  assert.equal(daemon.stderr, oneShot.stderr);
});

test("workflow check falls back after incompatible or failed daemon transport", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-cli-specd-fallback-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "spec.index"), "", "utf8");
  const canonicalRoot = await realpath(root);
  const runCheck = () =>
    invoke(["check", "--root", root, "--json"], root, join(sandbox, "state"));
  const oneShot = await runCheck();
  assert.equal(oneShot.status, 0, oneShot.stderr);

  const endpoint = await specdEndpointForRoot(root);
  for (const mode of ["incompatible", "transport-failure"] as const) {
    const server = createServer((socket) => {
      if (mode === "transport-failure") {
        socket.destroy();
        return;
      }
      socket.once("data", (chunk: Buffer) => {
        const request = JSON.parse(chunk.toString("utf8")) as { id: number };
        socket.end(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: request.id,
            protocolVersion: SPEC_D_PROTOCOL_VERSION + 1,
            workspaceVersion: 1,
            result: {
              workspaceVersion: 1,
              data: {
                protocolVersion: SPEC_D_PROTOCOL_VERSION + 1,
                root: canonicalRoot,
                methods: ["check", "health"],
              },
            },
          })}\n`,
        );
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(endpoint, () => resolve());
    });
    try {
      const result = await runCheck();
      assert.equal(result.status, oneShot.status, mode);
      assert.equal(result.stdout, oneShot.stdout, mode);
      assert.equal(result.stderr, oneShot.stderr, mode);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});
