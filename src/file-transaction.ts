import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface FileChange {
  /** POSIX repository-relative path. */
  readonly path: string;
  /** Exact preflight content, or null when the path must not exist. */
  readonly expected: string | null;
  /** New UTF-8 content, or null to delete the path. */
  readonly content: string | null;
  /** Optional permission bits to apply when creating a new path (used by logical path moves). */
  readonly mode?: number;
}

export type FileTransactionPreflightCode =
  | "CREATE_DIRECTORY_COUNT_UNSUPPORTED"
  | "CREATE_DIRECTORY_NESTED"
  | "CREATE_DIRECTORY_NOT_IMMEDIATE_PARENT";

export class FileTransactionPreflightError extends Error {
  constructor(
    readonly code: FileTransactionPreflightCode,
    message: string,
  ) {
    super(message);
    this.name = "FileTransactionPreflightError";
  }
}

export interface FileChangePreview {
  readonly path: string;
  readonly action: "create" | "update" | "delete";
  readonly before: string | null;
  readonly after: string | null;
}

export interface FileTransactionResult {
  readonly preview: readonly FileChangePreview[];
  readonly written: boolean;
  readonly cleanupWarnings: readonly string[];
}

export type FileTransactionRename = (from: string, to: string) => Promise<void>;
export type FileTransactionRemove = (path: string) => Promise<void>;

interface PreflightChange {
  readonly change: FileChange;
  readonly absolutePath: string;
  readonly originalMode?: number;
  readonly preview: FileChangePreview;
  stagePath?: string;
  backupPath?: string;
  installed?: boolean;
}

function relativePath(path: string): string {
  if (!path || path.includes("\\") || isAbsolute(path)) {
    throw new Error(`Expected a POSIX repository-relative path: ${path}`);
  }
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error(`Unsafe repository-relative path: ${path}`);
  }
  return path;
}

async function checkParents(
  root: string,
  absolutePath: string,
  allowedMissingParents?: ReadonlySet<string>,
): Promise<void> {
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(`Transaction root changed before commit: ${root}`);
  }
  const parentPath = dirname(absolutePath);
  const relativeParent = relative(root, parentPath);
  if (
    relativeParent === ".." ||
    relativeParent.startsWith(`..${sep}`) ||
    isAbsolute(relativeParent)
  ) {
    throw new Error(`Path escapes repository root: ${absolutePath}`);
  }
  let current = root;
  for (const segment of relativeParent.split(sep).filter(Boolean)) {
    current = join(current, segment);
    let details;
    try {
      details = await lstat(current);
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT" &&
        allowedMissingParents?.has(current)
      ) {
        if (current !== parentPath) {
          throw new FileTransactionPreflightError(
            "CREATE_DIRECTORY_NESTED",
            `Only the immediate target parent may be created: ${current}`,
          );
        }
        return;
      }
      throw error;
    }
    if (details.isSymbolicLink() || !details.isDirectory()) {
      throw new Error(`Mutation parent must be a real directory: ${current}`);
    }
  }
}

async function preflight(
  root: string,
  changes: readonly FileChange[],
  createDirectories: readonly string[],
): Promise<{ readonly prepared: PreflightChange[]; readonly directories: readonly string[] }> {
  if (createDirectories.length > 1) {
    throw new FileTransactionPreflightError(
      "CREATE_DIRECTORY_COUNT_UNSUPPORTED",
      "A file transaction may create at most one directory.",
    );
  }
  const directoryPaths = new Set<string>();
  const directories: string[] = [];
  for (const directory of createDirectories) {
    const path = relativePath(directory);
    if (directoryPaths.has(path)) throw new Error(`Duplicate transaction directory: ${path}`);
    directoryPaths.add(path);
    const absolutePath = resolve(root, ...path.split("/"));
    await checkParents(root, absolutePath);
    try {
      const details = await lstat(absolutePath);
      if (details.isSymbolicLink() || !details.isDirectory()) {
        throw new Error(`Transaction directory must be a real directory: ${path}`);
      }
      throw new Error(`Transaction directory must be absent before creation: ${path}`);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    directories.push(absolutePath);
  }
  const requestedDirectory = directories[0];
  const requestedRelativeDirectory = createDirectories[0];
  if (requestedDirectory !== undefined && requestedRelativeDirectory !== undefined) {
    const targetParents = changes.map(({ path }) =>
      dirname(resolve(root, ...relativePath(path).split("/"))),
    );
    if (!targetParents.includes(requestedDirectory)) {
      const hasNestedTargetParent = targetParents.some((targetParent) => {
        const relativeTargetParent = relative(requestedDirectory, targetParent);
        return (
          relativeTargetParent !== ".." &&
          !relativeTargetParent.startsWith(`..${sep}`) &&
          !isAbsolute(relativeTargetParent)
        );
      });
      const code = hasNestedTargetParent
        ? "CREATE_DIRECTORY_NESTED"
        : "CREATE_DIRECTORY_NOT_IMMEDIATE_PARENT";
      const message = hasNestedTargetParent
        ? `Only the immediate target parent may be created: ${requestedRelativeDirectory}`
        : `A transaction-created directory must be the immediate parent of a changed file: ${requestedRelativeDirectory}`;
      throw new FileTransactionPreflightError(code, message);
    }
  }
  const allowedMissingParents = new Set(directories);
  const seen = new Set<string>();
  const prepared: PreflightChange[] = [];
  for (const change of changes) {
    const path = relativePath(change.path);
    if (seen.has(path)) throw new Error(`Duplicate transaction path: ${path}`);
    seen.add(path);
    if (
      change.mode !== undefined &&
      (!Number.isInteger(change.mode) || change.mode < 0 || change.mode > 0o777)
    ) {
      throw new Error(`Invalid transaction file mode for ${path}: ${change.mode}`);
    }
    const absolutePath = resolve(root, ...path.split("/"));
    await checkParents(root, absolutePath, allowedMissingParents);
    let existingContent: string | null = null;
    let originalMode: number | undefined;
    try {
      const details = await lstat(absolutePath);
      if (details.isSymbolicLink() || !details.isFile()) {
        throw new Error(`Mutation target must be a regular file: ${path}`);
      }
      originalMode = details.mode & 0o777;
      existingContent = await readFile(absolutePath, "utf8");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    if (existingContent !== change.expected) {
      throw new Error(
        existingContent === null
          ? `Expected ${path} to be absent before the transaction.`
          : `File changed after preflight: ${path}`,
      );
    }
    if (change.content === null && existingContent === null) {
      throw new Error(`Cannot delete missing file: ${path}`);
    }
    const action =
      existingContent === null ? "create" : change.content === null ? "delete" : "update";
    prepared.push({
      change,
      absolutePath,
      ...(originalMode !== undefined ? { originalMode } : {}),
      preview: { path, action, before: existingContent, after: change.content },
    });
  }
  return {
    prepared: prepared.sort((left, right) =>
      left.preview.path < right.preview.path ? -1 : left.preview.path > right.preview.path ? 1 : 0,
    ),
    directories,
  };
}

async function assertTargetContent(
  root: string,
  entry: PreflightChange,
  expectedContent: string | null,
  changedMessage: string,
): Promise<void> {
  await checkParents(root, entry.absolutePath);
  let actualContent: string | null = null;
  try {
    const details = await lstat(entry.absolutePath);
    if (details.isSymbolicLink() || !details.isFile()) {
      throw new Error(`Mutation target changed type before commit: ${entry.preview.path}`);
    }
    actualContent = await readFile(entry.absolutePath, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  if (actualContent !== expectedContent) {
    throw new Error(changedMessage);
  }
}

async function assertTargetExpected(root: string, entry: PreflightChange): Promise<void> {
  await assertTargetContent(
    root,
    entry,
    entry.change.expected,
    `File changed after preflight: ${entry.preview.path}`,
  );
}

async function discardStages(
  root: string,
  prepared: readonly PreflightChange[],
): Promise<unknown[]> {
  const results = await Promise.allSettled(
    prepared.flatMap(({ stagePath }) =>
      stagePath
        ? [
            (async () => {
              await checkParents(root, stagePath);
              await rm(stagePath, { force: true });
            })(),
          ]
        : [],
    ),
  );
  return results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
}

/**
 * Stage a validated file set, then replace each path with same-directory atomic renames.
 * Caught commit failures trigger best-effort rollback of completed renames. A process crash or
 * power loss between path renames is not crash-atomic; this helper has no persistent journal.
 * Opt-in new parent directories are created only after preflight and are removed on rollback only
 * when empty; concurrent content makes rollback incomplete and is preserved.
 */
export async function applyFileTransaction(
  rootDirectory: string,
  changes: readonly FileChange[],
  options: {
    readonly dryRun?: boolean;
    /**
     * Optionally create one absent repository-relative directory transactionally. It must be
     * the immediate parent of at least one changed file; nested/multiple directory creation is
     * unsupported and rejected during preflight.
     */
    readonly createDirectories?: readonly string[];
    /** Replace the same-directory rename operation to verify rollback behavior. */
    readonly renameFile?: FileTransactionRename;
    /** Replace backup removal to verify that cleanup errors do not hide committed writes. */
    readonly removeBackup?: FileTransactionRemove;
  } = {},
): Promise<FileTransactionResult> {
  const root = resolve(rootDirectory);
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(`Transaction root must be a real directory: ${rootDirectory}`);
  }
  const { prepared, directories } = await preflight(root, changes, options.createDirectories ?? []);
  const preview = prepared.map(({ preview: entry }) => entry);
  if (options.dryRun || prepared.length === 0) {
    return { preview, written: false, cleanupWarnings: [] };
  }
  const renameFile = options.renameFile ?? rename;
  const createdDirectories: string[] = [];

  try {
    for (const directory of directories) {
      await checkParents(root, directory);
      await mkdir(directory);
      createdDirectories.push(directory);
    }
    for (const entry of prepared) {
      if (entry.change.content === null) continue;
      await checkParents(root, entry.absolutePath);
      entry.stagePath = `${entry.absolutePath}.codex-${randomUUID()}.tmp`;
      const stageMode = entry.originalMode ?? entry.change.mode;
      await writeFile(entry.stagePath, entry.change.content, {
        ...(stageMode !== undefined ? { mode: stageMode } : {}),
        flag: "wx",
      });
      if (stageMode !== undefined) await chmod(entry.stagePath, stageMode);
    }

    for (const entry of prepared) {
      await assertTargetExpected(root, entry);
    }

    for (const entry of prepared) {
      await assertTargetExpected(root, entry);
      if (entry.change.expected !== null) {
        const backupPath = `${entry.absolutePath}.codex-${randomUUID()}.bak`;
        await renameFile(entry.absolutePath, backupPath);
        entry.backupPath = backupPath;
      }
      if (entry.stagePath) {
        await renameFile(entry.stagePath, entry.absolutePath);
        entry.stagePath = undefined;
        entry.installed = true;
      } else {
        entry.installed = true;
      }
    }
  } catch (cause) {
    const rollbackErrors: unknown[] = [];
    for (const entry of [...prepared].reverse()) {
      let safeToRestoreBackup = true;
      if (entry.installed && entry.change.content !== null) {
        try {
          await assertTargetContent(
            root,
            entry,
            entry.change.content,
            `Rollback conflict at ${entry.preview.path}; the committed target changed, so its backup was retained.`,
          );
          await checkParents(root, entry.absolutePath);
          await rm(entry.absolutePath, { force: true });
        } catch (error) {
          rollbackErrors.push(error);
          safeToRestoreBackup = false;
        }
      } else if (entry.installed) {
        try {
          await assertTargetContent(
            root,
            entry,
            null,
            `Rollback conflict at ${entry.preview.path}; a target was recreated after deletion, so its backup was retained.`,
          );
        } catch (error) {
          rollbackErrors.push(error);
          safeToRestoreBackup = false;
        }
      }
      if (entry.backupPath && safeToRestoreBackup) {
        try {
          await assertTargetContent(
            root,
            entry,
            null,
            `Rollback conflict at ${entry.preview.path}; a target exists, so its backup was retained.`,
          );
          await renameFile(entry.backupPath, entry.absolutePath);
          entry.backupPath = undefined;
        } catch (error) {
          rollbackErrors.push(error);
        }
      }
    }
    rollbackErrors.push(...(await discardStages(root, prepared)));
    for (const directory of [...createdDirectories].reverse()) {
      try {
        await checkParents(root, directory);
        const details = await lstat(directory);
        if (details.isSymbolicLink() || !details.isDirectory()) {
          throw new Error(`Transaction-created directory changed type: ${directory}`);
        }
        await rmdir(directory);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
        rollbackErrors.push(
          new Error(
            `Could not remove transaction-created directory ${directory}; preserving its content.`,
            {
              cause: error,
            },
          ),
        );
      }
    }
    if (rollbackErrors.length) {
      throw new AggregateError(
        [cause, ...rollbackErrors],
        "File transaction failed and rollback was incomplete.",
      );
    }
    throw cause;
  }

  const removeBackup = options.removeBackup ?? ((path: string) => rm(path, { force: true }));
  const backups = prepared.filter((entry) => entry.backupPath);
  const cleanupResults = await Promise.allSettled(
    backups.map((entry) => removeBackup(entry.backupPath!)),
  );
  const cleanupWarnings = cleanupResults.flatMap((result, index) =>
    result.status === "rejected"
      ? [
          `Committed ${backups[index]!.preview.path}, but could not remove backup ${backups[index]!.backupPath}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
        ]
      : [],
  );
  return { preview, written: true, cleanupWarnings };
}
