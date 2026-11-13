import assert from "node:assert/strict";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { compareRepositoryText } from "../repository-order.js";
import { readExpectedFixture } from "./helpers/cli-expected.js";

const cli = fileURLToPath(new URL("../workflow-cli.js", import.meta.url));
const inputPath = fileURLToPath(
  new URL("../../test/fixtures/cli/input/create-spec.json", import.meta.url),
);
const expectedPath = fileURLToPath(
  new URL("../../test/fixtures/cli/expected/create-spec.json", import.meta.url),
);

interface Scenario {
  readonly name: string;
  readonly args: readonly string[];
  readonly stdin?: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly missingIndex?: boolean;
  readonly symlinkParent?: boolean;
  readonly lockStateHome?: "file";
  readonly transactionFailure?: boolean;
}

interface ExpectedScenario {
  readonly name: string;
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly repositoryState: "unchanged" | "changed-files";
  readonly changedFiles?: Readonly<Record<string, string>>;
  readonly createdDirectories?: readonly string[];
}

type SnapshotEntry =
  | { readonly kind: "directory"; readonly mode: number }
  | { readonly kind: "file"; readonly mode: number; readonly bytes: string }
  | { readonly kind: "symlink"; readonly mode: number; readonly target: string }
  | { readonly kind: "other"; readonly mode: number };
type RepositorySnapshot = Record<string, SnapshotEntry>;

test("workflow create spec matches paired CLI and repository fixtures", async (t) => {
  const input = JSON.parse(await readFile(inputPath, "utf8")) as {
    readonly scenarios: readonly Scenario[];
  };
  const expected = (await readExpectedFixture(expectedPath)) as {
    readonly scenarios: readonly ExpectedScenario[];
  };
  assert.deepEqual(
    input.scenarios.map(({ name }) => name),
    expected.scenarios.map(({ name }) => name),
  );

  for (const [index, scenario] of input.scenarios.entries()) {
    await t.test(scenario.name, async (scenarioTest) => {
      const sandbox = await mkdtemp(join(tmpdir(), "workflow-create-spec-"));
      const root = join(sandbox, "repository");
      const stateHome = join(
        sandbox,
        scenario.lockStateHome ? "state home" : "state",
      );
      const preload = join(sandbox, "fail-target-install.mjs");
      await mkdir(root);
      await mkdir(join(root, "specs"));
      await mkdir(join(root, "workflow", "plans"), { recursive: true });
      await mkdir(join(root, "workflow", "tasks"), { recursive: true });
      await writeFile(join(root, "keep.txt"), "preserve this file\n", "utf8");
      if (!scenario.missingIndex)
        await writeFile(join(root, "workflow/spec.index"), "", "utf8");
      for (const [path, content] of Object.entries(scenario.files ?? {})) {
        const target = join(root, ...path.split("/"));
        await mkdir(join(target, ".."), { recursive: true });
        await writeFile(target, content, "utf8");
      }
      let externalSentinel: string | undefined;
      if (scenario.symlinkParent) {
        const external = join(sandbox, "external");
        await mkdir(external);
        externalSentinel = join(external, "preserve.txt");
        await writeFile(externalSentinel, "outside repository\n", "utf8");
        await symlink(external, join(root, "linked"));
      }
      if (scenario.lockStateHome)
        await writeFile(stateHome, "state home is a file\n", "utf8");
      if (scenario.transactionFailure) {
        await writeFile(
          preload,
          [
            'import fs from "node:fs/promises";',
            'import { syncBuiltinESMExports } from "node:module";',
            "const originalLink = fs.link.bind(fs);",
            "fs.link = async (source, target) => {",
            '  if (String(target).endsWith("/Atomic.spec")) throw new Error("Injected target-install failure.");',
            "  return originalLink(source, target);",
            "};",
            "syncBuiltinESMExports();",
            "",
          ].join("\n"),
          "utf8",
        );
      }
      scenarioTest.after(async () =>
        rm(sandbox, { recursive: true, force: true }),
      );

      const before = await snapshot(root);
      const canonicalRoot = await realpath(root);
      const args = scenario.args.map((argument) =>
        argument.replaceAll("$ROOT", canonicalRoot),
      );
      const result = spawnSync(process.execPath, [cli, ...args], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          XDG_STATE_HOME: stateHome,
          ...(scenario.transactionFailure
            ? {
                NODE_OPTIONS:
                  `${process.env.NODE_OPTIONS ?? ""} --import=${preload}`.trim(),
              }
            : {}),
        },
        ...(scenario.stdin !== undefined ? { input: scenario.stdin } : {}),
        timeout: 10_000,
      });
      const golden = expected.scenarios[index]!;
      const normalize = (value: string) =>
        value.replaceAll(sandbox, "$TMP").replaceAll(canonicalRoot, "$ROOT");
      assert.equal(
        result.error,
        undefined,
        result.error?.message ?? "CLI process should spawn",
      );
      assert.equal(result.status, golden.status, "CLI exit status");
      assert.equal(normalize(result.stdout), golden.stdout, "stdout");
      assert.equal(normalize(result.stderr), golden.stderr, "stderr");

      const after = await snapshot(root);
      if (
        scenario.name ===
        "create-spec-json-mixed-derives-multiline-same-basename"
      ) {
        const created = await readFile(
          join(root, "specs/team/Feature.spec"),
          "utf8",
        );
        assert.match(
          created,
          /derives_from  \[@plan\.SourcePlan\.O1, @task\.SourceEpic\.T1\]/,
        );
        assert.match(
          created,
          /T1  a test links both repository artifact kinds/,
        );
      }
      if (golden.repositoryState === "unchanged") {
        assert.deepEqual(
          after,
          before,
          "refused or rolled-back create preserves all repository paths and bytes",
        );
      } else {
        const expectedAfter: RepositorySnapshot = { ...before };
        const directoryMode = 0o777 & ~process.umask();
        for (const path of golden.createdDirectories ?? [])
          expectedAfter[path] = { kind: "directory", mode: directoryMode };
        for (const [path, content] of Object.entries(
          golden.changedFiles ?? {},
        )) {
          const current = before[path];
          expectedAfter[path] = {
            kind: "file",
            mode:
              current?.kind === "file"
                ? current.mode
                : 0o666 & ~process.umask(),
            bytes: Buffer.from(content, "utf8").toString("base64"),
          };
        }
        assert.deepEqual(
          after,
          expectedAfter,
          "only listed spec/index paths and parent directories change",
        );
      }
      if (externalSentinel)
        assert.equal(
          await readFile(externalSentinel, "utf8"),
          "outside repository\n",
        );
    });
  }
});

test("workflow create spec reports committed stage-cleanup warnings in JSON", async (t) => {
  const sandbox = await mkdtemp(
    join(tmpdir(), "workflow-create-spec-cleanup-"),
  );
  const root = join(sandbox, "repository");
  const stateHome = join(sandbox, "state");
  const preload = join(sandbox, "fail-stage-cleanup.mjs");
  await mkdir(join(root, "specs"), { recursive: true });
  await writeFile(join(root, "workflow/spec.index"), "", "utf8");
  await writeFile(
    preload,
    [
      'import fs from "node:fs/promises";',
      'import { syncBuiltinESMExports } from "node:module";',
      "const originalRm = fs.rm.bind(fs);",
      "fs.rm = async (path, options) => {",
      '  if (String(path).endsWith(".tmp")) {',
      '    const error = new Error("fixture refused stage cleanup");',
      '    error.code = "EACCES";',
      "    throw error;",
      "  }",
      "  return originalRm(path, options);",
      "};",
      "syncBuiltinESMExports();",
      "",
    ].join("\n"),
    "utf8",
  );
  t.after(async () => rm(sandbox, { recursive: true, force: true }));
  const result = spawnSync(
    process.execPath,
    [
      cli,
      "create",
      "spec",
      "--id",
      "CleanupWarning",
      "--path",
      "specs/CleanupWarning.spec",
      "--set",
      "status=proposed",
      "--set",
      "basis=cleanup test",
      "--set",
      "location=src/cleanup.ts",
      "--root",
      root,
      "--json",
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_OPTIONS:
          `${process.env.NODE_OPTIONS ?? ""} --import=${preload}`.trim(),
        XDG_STATE_HOME: stateHome,
      },
      timeout: 10_000,
    },
  );
  assert.equal(
    result.error,
    undefined,
    result.error?.message ?? "CLI process should spawn",
  );
  assert.equal(result.status, 0, "committed creation remains successful");
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout) as {
    readonly ok: boolean;
    readonly warnings?: readonly string[];
  };
  assert.equal(output.ok, true);
  assert.equal(output.warnings?.length, 2);
  assert.ok(
    output.warnings?.every((warning) =>
      warning.includes("fixture refused stage cleanup"),
    ),
  );
  assert.equal(
    await readFile(join(root, "workflow/spec.index"), "utf8"),
    "specs/CleanupWarning.spec\n",
  );
  assert.equal(
    await readFile(join(root, "specs", "CleanupWarning.spec"), "utf8"),
    "spec CleanupWarning\nstatus    proposed\nbasis     cleanup test\nlocation  src/cleanup.ts\n",
  );
});

async function snapshot(root: string): Promise<RepositorySnapshot> {
  const entries: RepositorySnapshot = {
    ".": { kind: "directory", mode: (await lstat(root)).mode & 0o777 },
  };
  async function visit(directory: string, prefix = ""): Promise<void> {
    const children = await readdir(directory, { withFileTypes: true });
    children.sort((left, right) =>
      compareRepositoryText(left.name, right.name),
    );
    for (const child of children) {
      const path = prefix ? `${prefix}/${child.name}` : child.name;
      const absolute = join(directory, child.name);
      const details = await lstat(absolute);
      const mode = details.mode & 0o777;
      if (details.isDirectory()) {
        entries[path] = { kind: "directory", mode };
        await visit(absolute, path);
      } else if (details.isSymbolicLink()) {
        entries[path] = {
          kind: "symlink",
          mode,
          target: await readlink(absolute),
        };
      } else if (details.isFile()) {
        entries[path] = {
          kind: "file",
          mode,
          bytes: (await readFile(absolute)).toString("base64"),
        };
      } else {
        entries[path] = { kind: "other", mode };
      }
    }
  }
  await visit(root);
  return entries;
}
