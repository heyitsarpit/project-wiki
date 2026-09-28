import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  applyFileTransaction,
  type FileChange,
  type FileChangePreview,
  type FileTransactionOptions,
} from "./file-transaction.js";
import { withRepositoryLock } from "./repository-lock.js";
import {
  assertRepositorySourceSnapshot,
  captureRepositorySourceSnapshot,
  discoverRepository,
  type RepositoryDiagnostic,
} from "./repository-discovery.js";

export {
  assertRepositorySourceSnapshot,
  captureRepositorySourceSnapshot,
  discoverRepository,
  listRepositoryFiles,
} from "./repository-discovery.js";
export type {
  DiscoveredArtifact,
  RepositoryDiagnostic,
  RepositoryArtifactCodecObserver,
  RepositoryDiscovery,
  RepositoryFile,
  RepositorySourceSnapshot,
} from "./repository-discovery.js";

export interface SpecIndexRepairResult {
  readonly paths: readonly string[];
  readonly diagnostics: readonly RepositoryDiagnostic[];
  readonly written: boolean;
  readonly preview: readonly FileChangePreview[];
  readonly cleanupWarnings: readonly string[];
}

export interface SpecIndexRepairOptions {
  readonly dryRun?: boolean;
  /** Additional caller-owned state check run at each transaction snapshot boundary. */
  readonly assertReadSnapshot?: () => Promise<void>;
  /** Replace backup removal so callers can handle and report committed cleanup warnings. */
  readonly transactionOptions?: Pick<FileTransactionOptions, "removeBackup">;
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function indexContents(paths: readonly string[]): string {
  return paths.length ? `${paths.join("\n")}\n` : "";
}

interface SpecIndexSnapshot {
  readonly expected: string | null;
  readonly isReplaceable: boolean;
}

async function captureSpecIndexSnapshot(
  indexPath: string,
): Promise<SpecIndexSnapshot> {
  let details;
  try {
    details = await lstat(indexPath);
  } catch (error) {
    if (isNodeError(error, "ENOENT"))
      return { expected: null, isReplaceable: true };
    throw error;
  }
  if (details.isSymbolicLink() || !details.isFile()) {
    return { expected: null, isReplaceable: false };
  }
  return { expected: await readFile(indexPath, "utf8"), isReplaceable: true };
}

async function assertIndexSnapshot(
  indexPath: string,
  expected: string | null,
): Promise<void> {
  let actual: string | null = null;
  try {
    const details = await lstat(indexPath);
    if (details.isSymbolicLink() || !details.isFile()) {
      throw new Error("Refusing to replace a non-regular spec.index file.");
    }
    actual = await readFile(indexPath, "utf8");
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
  }
  if (actual !== expected)
    throw new Error("File changed after preflight: spec.index");
}

async function repairSpecIndexUnlocked(
  rootDirectory: string,
  options: SpecIndexRepairOptions,
): Promise<SpecIndexRepairResult> {
  const root = resolve(rootDirectory);
  const sourceSnapshot = await captureRepositorySourceSnapshot(root);
  const indexPath = join(root, "spec.index");
  const indexSnapshot = await captureSpecIndexSnapshot(indexPath);

  const discovery = await discoverRepository(root, sourceSnapshot);
  const assertReadSnapshot = async () => {
    await options.assertReadSnapshot?.();
    await assertRepositorySourceSnapshot(root, sourceSnapshot);
  };
  const paths = discovery.specs.map(({ path }) => path);
  const diagnostics = discovery.specs.flatMap((spec) => [...spec.diagnostics]);
  const firstPathById = new Map<string, string>();

  for (const spec of discovery.specs) {
    const name = spec.model.name;
    if (!name) continue;
    const existingPath = firstPathById.get(name);
    if (existingPath) {
      diagnostics.push({
        code: "DUPLICATE_SPEC_ID",
        filePath: spec.path,
        line: 1,
        message: `Spec ID ${name} is already declared in ${existingPath}.`,
      });
    } else {
      firstPathById.set(name, spec.path);
    }
  }

  // Discovery sorts specs by path, and every local error is collected before any write.
  if (diagnostics.length > 0) {
    await assertReadSnapshot();
    return {
      paths,
      diagnostics,
      written: false,
      preview: [],
      cleanupWarnings: [],
    };
  }

  if (!indexSnapshot.isReplaceable) {
    throw new Error("Refusing to replace a non-regular spec.index file.");
  }
  const expectedIndex = indexSnapshot.expected;
  const contents = indexContents(paths);
  const change: FileChange[] =
    expectedIndex === contents
      ? []
      : [{ path: "spec.index", expected: expectedIndex, content: contents }];
  if (change.length === 0) {
    await assertReadSnapshot();
    await assertIndexSnapshot(indexPath, expectedIndex);
    return {
      paths,
      diagnostics: [],
      written: false,
      preview: [],
      cleanupWarnings: [],
    };
  }
  const transaction = await applyFileTransaction(root, change, {
    ...options.transactionOptions,
    dryRun: options.dryRun,
    assertReadSnapshot,
  });
  return {
    paths,
    diagnostics: [],
    written: transaction.written,
    preview: transaction.preview,
    cleanupWarnings: transaction.cleanupWarnings,
  };
}

export function repairSpecIndex(
  rootDirectory: string,
  options: SpecIndexRepairOptions = {},
): Promise<SpecIndexRepairResult> {
  return withRepositoryLock(rootDirectory, () =>
    repairSpecIndexUnlocked(rootDirectory, options),
  );
}
