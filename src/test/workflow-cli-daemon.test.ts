import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { SPEC_D_PROTOCOL_VERSION } from "../specd-protocol.js";
import { specdEndpointForRoot } from "../specd-endpoint.js";
import { startSpecdServer } from "../specd-server.js";
import { createSpecdWorkflowApplicationService } from "../specd-workflow-application.js";
import { workflowApplicationService } from "../workflow-application.js";

test("CLI query service reuses a reconciled daemon and returns invalid repository diagnostics", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "workflow-query-daemon-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow", "tasks", "Build"), { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "");
  await writeFile(
    join(root, "workflow", "tasks", "Build", "epic.task"),
    "epic Build\n    title Build\n    status active\n",
  );
  const phasePath = join(root, "workflow", "tasks", "Build", "P1.task");
  const phase =
    "phase P1\n    title Foundation\n    tasks\n        T1\n            title First\n            status open\n            priority high\n";
  await writeFile(phasePath, phase);
  const fixture = JSON.parse(
    await readFile(
      new URL(
        "../../test/fixtures/cli/input/query-spec-references.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ) as { files: Record<string, string> };
  for (const [path, source] of Object.entries(fixture.files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  const server = await startSpecdServer(root, { startWatching: false });
  t.after(() => server.close());
  const service = createSpecdWorkflowApplicationService({
    async execute() {
      throw new Error("Unexpected one-shot query fallback.");
    },
  });
  const query = {
    version: 1,
    op: "query.list",
    root,
    requestId: "query-1",
    input: { kind: "task", ready: true },
  } as const;
  assert.deepEqual(
    await service.execute(query),
    await workflowApplicationService.execute(query),
  );
  const specQueries = [
    {
      version: 1,
      op: "query.list",
      root,
      requestId: "spec-list",
      input: { kind: "spec" },
    },
    {
      version: 1,
      op: "query.show",
      root,
      requestId: "spec-show",
      input: { reference: "@spec.Alpha" },
    },
    {
      version: 1,
      op: "query.references",
      root,
      requestId: "spec-refs",
      input: { reference: "@spec.Alpha" },
    },
  ] as const;
  for (const request of specQueries) {
    const expected = await workflowApplicationService.execute(request);
    assert.equal(expected.ok, true);
    assert.deepEqual(await service.execute(request), expected);
  }

  await writeFile(
    phasePath,
    phase + "            blocked_by [@task.Build.T999]\n",
  );
  const fresh = await workflowApplicationService.execute(query);
  assert.equal(fresh.ok, false);
  assert.deepEqual(await service.execute(query), fresh);
  for (const request of specQueries) {
    const expected = await workflowApplicationService.execute(request);
    assert.equal(expected.ok, false);
    assert.deepEqual(await service.execute(request), expected);
  }
});

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));

function invoke(
  args: readonly string[],
  root: string,
  stateHome: string,
  input?: string,
): Promise<{
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, XDG_STATE_HOME: stateHome },
    cwd: root,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  if (input !== undefined) child.stdin?.end(input);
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

test("workflow check runs one-shot even beside a compatible specd", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-cli-specd-rpc-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const canonicalRoot = await realpath(root);
  const endpoint = await specdEndpointForRoot(root);
  const oneShotQuery = await invoke(
    ["list", "task", "--json", "--root", root],
    root,
    join(sandbox, "state"),
  );
  const methods: string[] = [];
  const diagnostic = {
    filePath: "workflow/spec.index",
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
                methods: [
                  "check",
                  "health",
                  "references",
                  "graph",
                  "definition",
                  "status",
                  "editor/analysis",
                  "editor/definition",
                  "editor/hover",
                  "editor/format",
                  "shutdown",
                ],
                notifications: [
                  "files/created",
                  "files/changed",
                  "files/deleted",
                  "editor/open",
                  "editor/change",
                  "editor/close",
                ],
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
  assert.deepEqual(
    methods,
    [],
    "check never asks the daemon, whose incremental view has no link warnings",
  );
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    `${JSON.stringify({
      ok: true,
      command: "check",
      root: resolve(root),
      diagnostics: [],
    })}\n`,
  );
  assert.notEqual(diagnostic.code, "");
  assert.equal(result.stderr, "");

  methods.length = 0;
  for (const [args, status] of [
    [["--help"], 0],
    [["--version"], 0],
    [["check", "--help"], 0],
    [["list", "--help"], 0],
    [["init"], 0],
  ] as const) {
    const invocation = await invoke(args, root, join(sandbox, "state"));
    assert.equal(invocation.status, status, args.join(" "));
  }
  assert.deepEqual(
    methods,
    [],
    "help, version, and init do not connect to specd",
  );
  const oldDaemonQuery = await invoke(
    ["list", "task", "--json", "--root", root],
    root,
    join(sandbox, "state"),
  );
  assert.deepEqual(oldDaemonQuery, oneShotQuery);
  assert.deepEqual(
    methods,
    ["initialize"],
    "an older compatible daemon leaves query projection to one-shot",
  );
});

test(
  "CLI list show and next preserve text JSON filters ordering progress and fresh disk errors",
  { timeout: 60_000 },
  async (t) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "workflow-query-cli-parity-")),
    );
    t.after(() => rm(root, { recursive: true, force: true }));
    const directory = join(root, "workflow", "tasks", "Build");
    await mkdir(directory, { recursive: true });
    await writeFile(join(root, "workflow/spec.index"), "");
    await writeFile(
      join(directory, "epic.task"),
      "epic Build\n    title Build project\n    status active\n",
    );
    const phase =
      "phase P1\n    title Foundation\n    tasks\n        T10\n            title Child work\n            status open\n            priority low\n            parent [@task.Build.T2]\n            blocked_by [@task.Build.T2]\n        T2\n            title Parent work\n            status open\n            priority high\n            assignee Alex\n            labels [api]\n        T1\n            title Completed work\n            status done\n            priority medium\n";
    const phasePath = join(directory, "P1.task");
    await writeFile(phasePath, phase);
    const commands = [
      ["list", "task"],
      ["list", "epic"],
      ["list", "task", "--ready"],
      ["list", "task", "--blocked"],
      [
        "list",
        "task",
        "--text",
        "Parent",
        "--status",
        "open",
        "--epic",
        "Build",
        "--phase",
        "P1",
        "--assignee",
        "Alex",
        "--priority",
        "high",
        "--label",
        "api",
      ],
      ["show", "@task.Build.T2", "--tree"],
      ["show", "@task.Build.T10", "--why"],
      ["show", "@epic.Build"],
      ["show", "@phase.Build.P1"],
      ["show", "@task.Build.T999"],
      ["next", "--epic", "Build"],
    ];
    const invocations = commands.flatMap((args) => [args, [...args, "--json"]]);
    const run = (args: readonly string[]) =>
      invoke([...args, "--root", root], root, join(root, ".state"));
    const oneShot = [];
    for (const args of invocations) oneShot.push(await run(args));
    const protocolRequests = [
      {
        version: 1,
        op: "query.list",
        root,
        requestId: "list",
        input: { kind: "task", ready: true },
      },
      {
        version: 1,
        op: "query.show",
        root,
        requestId: "show",
        input: { reference: "@epic.Build" },
      },
      { version: 1, op: "query.next", root, requestId: "next", input: {} },
      {
        version: 1,
        op: "query.batch",
        root,
        requestId: "batch",
        input: {
          queries: [
            { op: "query.list", input: { kind: "task" } },
            {
              op: "query.show",
              input: { reference: "@task.Build.T2", tree: true },
            },
            { op: "query.next", input: {} },
          ],
        },
      },
    ];
    const protocolRun = (request: unknown) =>
      invoke(["--json"], root, join(root, ".state"), JSON.stringify(request));
    const oneShotProtocol = [];
    for (const request of protocolRequests)
      oneShotProtocol.push(await protocolRun(request));
    const server = await startSpecdServer(root, {
      startWatching: true,
      workspaceOptions: { watchDebounceMs: 60_000 },
    });
    t.after(() => server.close());
    for (const [index, args] of invocations.entries())
      assert.deepEqual(await run(args), oneShot[index], args.join(" "));
    for (const [index, request] of protocolRequests.entries())
      assert.deepEqual(
        await protocolRun(request),
        oneShotProtocol[index],
        request.op,
      );

    await writeFile(
      phasePath,
      phase.replace("Parent work", "Fresh parent work"),
    );
    const fresh = await run(["list", "task", "--text", "Fresh", "--json"]);
    assert.equal(fresh.status, 0, fresh.stderr + fresh.stdout);
    assert.match(fresh.stdout, /Fresh parent work/);
    await writeFile(
      phasePath,
      phase.replace("@task.Build.T2", "@task.Build.T999"),
    );
    const invalid = await run(["next", "--json"]);
    assert.equal(invalid.status, 1, invalid.stderr + invalid.stdout);
    await server.close();
    assert.deepEqual(invalid, await run(["next", "--json"]));
    await writeFile(
      phasePath,
      phase.replace("Parent work", "Fresh parent work"),
    );
    assert.deepEqual(
      fresh,
      await run(["list", "task", "--text", "Fresh", "--json"]),
    );
  },
);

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
  await writeFile(
    root + "/workflow/spec.index",
    "specs/ActorLeaseDisposal.spec\n",
  );

  const runCheck = () =>
    invoke(["check", "--root", root, "--json"], root, join(sandbox, "state"));

  const oneShot = await runCheck();
  assert.equal(oneShot.status, 0, `${oneShot.stderr}${oneShot.stdout}`);
  assert.equal(oneShot.stderr, "");

  const server = await startSpecdServer(root, { startWatching: false });
  t.after(() => server.close());
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/Missing.spec\n",
    "utf8",
  );

  const oneShotAfterEdit = await runCheck();
  assert.equal(oneShotAfterEdit.status, 1, oneShotAfterEdit.stderr);
  assert.match(oneShotAfterEdit.stdout, /SPEC_INDEX_STALE/);

  const withNoWatchDaemon = await runCheck();
  assert.equal(withNoWatchDaemon.status, oneShotAfterEdit.status);
  assert.equal(withNoWatchDaemon.stdout, oneShotAfterEdit.stdout);
  assert.equal(withNoWatchDaemon.stderr, oneShotAfterEdit.stderr);
});

test("workflow check beside a daemon sees an immediate workflow/spec.index edit", async (t) => {
  const sandbox = await mkdtemp(
    join(tmpdir(), "workflow-cli-specd-index-refresh-"),
  );
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const server = await startSpecdServer(root, {
    startWatching: true,
    workspaceOptions: { watchDebounceMs: 60_000 },
  });
  t.after(() => server.close());
  assert.ok(server.workspace.activeWatcherCount > 0);

  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/Missing.spec\n",
    "utf8",
  );
  const daemon = await invoke(
    ["check", "--root", root, "--json"],
    root,
    join(sandbox, "state"),
  );
  assert.equal(daemon.status, 1, daemon.stderr);
  assert.match(daemon.stdout, /SPEC_INDEX_STALE/);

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

test("workflow check beside a daemon sees an immediate external spec edit", async (t) => {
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
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/ActorLeaseDisposal.spec\n",
  );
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
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  const canonicalRoot = await realpath(root);
  const runCheck = () =>
    invoke(["check", "--root", root, "--json"], root, join(sandbox, "state"));
  const oneShot = await runCheck();
  assert.equal(oneShot.status, 0, oneShot.stderr);
  const queryCommands = [
    ["list", "task"],
    ["show", "@task.Missing.T1"],
    ["next"],
  ].flatMap((args) => [args, [...args, "--json"]]);
  const queryRun = (args: readonly string[]) =>
    invoke([...args, "--root", root], root, join(sandbox, "state"));
  const oneShotQueries = [];
  for (const args of queryCommands) oneShotQueries.push(await queryRun(args));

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
      for (const [index, args] of queryCommands.entries())
        assert.deepEqual(
          await queryRun(args),
          oneShotQueries[index],
          `${mode}: ${args.join(" ")}`,
        );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});

test("workflow check beside a fresh daemon prints the same warnings as one-shot", async (t) => {
  const sandbox = await mkdtemp(join(tmpdir(), "workflow-cli-specd-warn-"));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const root = join(sandbox, "repo");
  await mkdir(join(root, "workflow/tasks/V3"), { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  await writeFile(
    join(root, "workflow/tasks/V3/epic.task"),
    "epic         V3\ntitle        Flow\nstatus       active\n",
    "utf8",
  );
  await writeFile(
    join(root, "workflow/tasks/V3/log.task"),
    "log V3\nnote 2026-11-09T03:15:00Z\n    Retired @task.V3.T9.\n",
    "utf8",
  );
  const runCheck = () =>
    invoke(["check", "--root", root, "--json"], root, join(sandbox, "state"));
  const oneShot = await runCheck();
  assert.equal(oneShot.status, 0, oneShot.stderr);
  assert.match(oneShot.stdout, /UNRESOLVED_PROSE_REFERENCE/);

  const server = await startSpecdServer(root, { startWatching: true });
  t.after(() => server.close());
  const withDaemon = await runCheck();
  assert.equal(withDaemon.status, oneShot.status);
  assert.equal(withDaemon.stdout, oneShot.stdout);
  assert.equal(withDaemon.stderr, oneShot.stderr);
});
