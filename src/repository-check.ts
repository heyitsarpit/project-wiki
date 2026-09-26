import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { validateRepository } from "./repository-graph.js";
import {
  discoverRepository,
  type RepositoryDiagnostic,
  type RepositoryDiscovery,
} from "./repository.js";
import { compareRepositoryText } from "./repository-order.js";

/** Stable, structured result of checking one discovered repository snapshot. */
export interface RepositoryCheckResult {
  readonly ok: boolean;
  readonly diagnostics: readonly RepositoryDiagnostic[];
}

function compareDiagnostics(left: RepositoryDiagnostic, right: RepositoryDiagnostic): number {
  return (
    compareRepositoryText(left.filePath, right.filePath) ||
    left.line - right.line ||
    compareRepositoryText(left.code, right.code)
  );
}

/**
 * Aggregate artifact and graph validation with diagnostics supplied by repository-level checks,
 * such as the filesystem-backed spec.index check.
 */
export function buildRepositoryCheckResult(
  discovery: RepositoryDiscovery,
  repositoryDiagnostics: readonly RepositoryDiagnostic[] = [],
): RepositoryCheckResult {
  const diagnostics = [...validateRepository(discovery), ...repositoryDiagnostics].sort(
    compareDiagnostics,
  );
  return { ok: diagnostics.length === 0, diagnostics };
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function assertRootDirectory(root: string): Promise<void> {
  let details;
  try {
    details = await lstat(root);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      throw new Error(`Repository root does not exist: ${root}`);
    }
    throw error;
  }
  if (details.isSymbolicLink() || !details.isDirectory()) {
    throw new Error(`Repository root must be a real directory: ${root}`);
  }
}

async function specIndexDiagnostic(
  root: string,
  discoveredPaths: readonly string[],
): Promise<RepositoryDiagnostic | undefined> {
  const indexPath = join(root, "spec.index");
  let details;
  try {
    details = await lstat(indexPath);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      return {
        filePath: "spec.index",
        line: 1,
        code: "SPEC_INDEX_MISSING",
        message: "spec.index is missing; run workflow repair index.",
      };
    }
    throw error;
  }
  if (details.isSymbolicLink() || !details.isFile()) {
    return {
      filePath: "spec.index",
      line: 1,
      code: "SPEC_INDEX_NOT_REGULAR",
      message: "spec.index must be a regular file.",
    };
  }

  const currentContents = await readFile(indexPath, "utf8");
  const expectedContents = discoveredPaths.length ? `${discoveredPaths.join("\n")}\n` : "";
  if (currentContents !== expectedContents) {
    return {
      filePath: "spec.index",
      line: 1,
      code: "SPEC_INDEX_STALE",
      message: "spec.index does not match discovered .spec paths; run workflow repair index.",
    };
  }
  return undefined;
}

/** Discover and check a repository, including its filesystem-backed spec.index. */
export async function checkRepository(rootDirectory: string): Promise<RepositoryCheckResult> {
  const root = resolve(rootDirectory);
  await assertRootDirectory(root);
  const discovery = await discoverRepository(root);
  const indexDiagnostic = await specIndexDiagnostic(
    root,
    discovery.specs.map(({ path }) => path),
  );
  return buildRepositoryCheckResult(discovery, indexDiagnostic ? [indexDiagnostic] : []);
}
