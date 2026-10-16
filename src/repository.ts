import { lstat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type {
  FileChange,
  FileChangePreview,
  FileTransactionOptions,
} from "./file-transaction.js";
import {
  readCheckedRepositorySnapshot,
  type RepositoryArtifactCodecObserver,
} from "./checked-repository.js";
import {
  executeRepositoryMutation,
  type RepositoryMutationObserver,
} from "./repository-mutation.js";
import type { RepositoryDiagnostic } from "./repository-discovery.js";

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
  readonly mutationObserver?: RepositoryMutationObserver;
  readonly artifactObserver?: RepositoryArtifactCodecObserver;
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function indexContents(paths: readonly string[]): string {
  return paths.length ? `${paths.join("\n")}\n` : "";
}

async function assertIndexSnapshot(
  indexPath: string,
  expected: string | null,
): Promise<void> {
  let actual: string | null = null;
  try {
    const parent = await lstat(dirname(indexPath));
    if (parent.isSymbolicLink() || !parent.isDirectory()) {
      throw new Error(
        "Refusing to index through a non-directory workflow path.",
      );
    }
    const details = await lstat(indexPath);
    if (details.isSymbolicLink() || !details.isFile()) {
      throw new Error(
        "Refusing to replace a non-regular workflow/spec.index file.",
      );
    }
    actual = await readFile(indexPath, "utf8");
  } catch (error) {
    if (!isNodeError(error, "ENOENT")) throw error;
  }
  if (actual !== expected)
    throw new Error("File changed after preflight: workflow/spec.index");
}

export function repairSpecIndex(
  rootDirectory: string,
  options: SpecIndexRepairOptions = {},
): Promise<SpecIndexRepairResult> {
  return executeRepositoryMutation(
    rootDirectory,
    async (context) => {
      const checkedData = readCheckedRepositorySnapshot(
        context.checkedSnapshot,
      );
      if (!checkedData) {
        throw new Error("Index repair received an unchecked repository view.");
      }
      const { discovery, specIndex } = checkedData;
      const indexPath = join(context.root, "workflow/spec.index");
      const expectedIndex = specIndex.actualContents ?? null;
      let legacyContents: string | null = null;
      try {
        const legacyPath = join(context.root, "spec.index");
        const details = await lstat(legacyPath);
        if (details.isSymbolicLink() || !details.isFile()) {
          throw new Error(
            "Refusing to migrate a non-regular root spec.index file.",
          );
        }
        legacyContents = await readFile(legacyPath, "utf8");
      } catch (error) {
        if (!isNodeError(error, "ENOENT")) throw error;
      }
      let createWorkflow = false;
      try {
        const details = await lstat(join(context.root, "workflow"));
        if (details.isSymbolicLink() || !details.isDirectory()) {
          throw new Error(
            "Refusing to index through a non-directory workflow path.",
          );
        }
      } catch (error) {
        if (!isNodeError(error, "ENOENT")) throw error;
        createWorkflow = true;
      }
      const isReplaceable =
        specIndex.entryType === "regular" || specIndex.entryType === "missing";
      const paths = discovery.specs.map(({ path }) => path);
      const diagnostics = discovery.specs.flatMap((spec) => [
        ...spec.diagnostics,
      ]);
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

      const contents = indexContents(paths);
      const changes: FileChange[] =
        diagnostics.length > 0 || !isReplaceable || expectedIndex === contents
          ? []
          : [
              {
                path: "workflow/spec.index",
                expected: expectedIndex,
                content: contents,
              },
            ];

      if (
        diagnostics.length === 0 &&
        isReplaceable &&
        legacyContents !== null
      ) {
        if (!changes.some(({ path }) => path === "workflow/spec.index")) {
          changes.push({
            path: "workflow/spec.index",
            expected: expectedIndex,
            content: contents,
          });
        }
        changes.push({
          path: "spec.index",
          expected: legacyContents,
          content: null,
        });
      }

      return {
        changes,
        dryRun: options.dryRun,
        transactionOptions: {
          ...options.transactionOptions,
          createDirectories:
            createWorkflow &&
            changes.some(({ path }) => path === "workflow/spec.index")
              ? ["workflow"]
              : [],
        },
        assertReadSnapshot: async () => {
          await options.assertReadSnapshot?.();
          if (diagnostics.length === 0 && changes.length === 0) {
            await assertIndexSnapshot(indexPath, expectedIndex);
          }
        },
        validate: async () => {
          // Discovery sorts specs by path, and every local error is collected before any write.
          if (diagnostics.length > 0) return;
          if (!isReplaceable) {
            throw new Error(
              "Refusing to replace a non-regular workflow/spec.index file.",
            );
          }
        },
        postcondition: async (_context, transaction) => ({
          paths,
          diagnostics,
          written: transaction.written,
          preview: transaction.preview,
          cleanupWarnings: transaction.cleanupWarnings,
        }),
      };
    },
    {
      observer: options.mutationObserver,
      artifactObserver: options.artifactObserver,
    },
  );
}
