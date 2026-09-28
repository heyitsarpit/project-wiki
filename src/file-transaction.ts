import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  link,
  mkdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { compareRepositoryText } from "./repository-order.js";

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
  | "CREATE_DIRECTORY_NESTED"
  | "CREATE_DIRECTORY_NOT_IMMEDIATE_PARENT"
  | "CREATE_DIRECTORY_MODE_SCOPE_UNSUPPORTED"
  | "INVALID_DIRECTORY_MODE"
  | "HARD_LINK_UNSUPPORTED"
  | "TEMPORARY_DIRECTORY_MODE_CHANGED"
  | "TEMPORARY_DIRECTORY_SCOPE_UNSUPPORTED";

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
/** Creates a same-directory hard link and fails rather than replacing an existing target. */
export type FileTransactionLink = (from: string, to: string) => Promise<void>;
export type FileTransactionHardLinkProbe = (
  directoryPath: string,
) => Promise<void>;
export type FileTransactionRemove = (path: string) => Promise<void>;
export type FileTransactionDirectoryChmod = (
  path: string,
  mode: number,
) => Promise<void>;

interface PreflightChange {
  readonly change: FileChange;
  readonly absolutePath: string;
  readonly originalMode?: number;
  readonly preview: FileChangePreview;
  readonly noOp: boolean;
  stagePath?: string;
  stageIdentity?: { readonly dev: number; readonly ino: number };
  backupPath?: string;
  installed?: boolean;
}

interface TemporaryWritableDirectory {
  readonly absolutePath: string;
  readonly expectedMode: number;
  readonly writableMode: number;
}

interface CreatedDirectory {
  readonly absolutePath: string;
  readonly allowedModes: Set<number>;
  identity?: { readonly dev: number; readonly ino: number };
}

function isAtOrBelow(ancestor: string, candidate: string): boolean {
  const path = relative(ancestor, candidate);
  return (
    path === "" ||
    (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
  );
}

function relativePath(path: string): string {
  if (!path || path.includes("\\") || isAbsolute(path)) {
    throw new Error(`Expected a POSIX repository-relative path: ${path}`);
  }
  const segments = path.split("/");
  if (
    segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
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
        let missing = current;
        const remaining = relative(current, parentPath)
          .split(sep)
          .filter(Boolean);
        for (const segment of remaining) {
          missing = join(missing, segment);
          if (!allowedMissingParents.has(missing)) {
            throw new FileTransactionPreflightError(
              "CREATE_DIRECTORY_NESTED",
              `Every missing target ancestor must be requested for creation: ${missing}`,
            );
          }
        }
        return;
      }
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT" &&
        [...(allowedMissingParents ?? [])].some((directory) =>
          isAtOrBelow(directory, current),
        )
      ) {
        throw new FileTransactionPreflightError(
          "CREATE_DIRECTORY_NESTED",
          `Every missing target ancestor must be requested for creation: ${current}`,
        );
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
  createDirectoryMode?: number,
  temporarilyWritableDirectory?: {
    readonly path: string;
    readonly expectedMode: number;
  },
): Promise<{
  readonly prepared: PreflightChange[];
  readonly directories: readonly string[];
  readonly createDirectoryMode?: number;
  readonly temporarilyWritableDirectory?: TemporaryWritableDirectory;
}> {
  if (createDirectoryMode !== undefined) {
    if (createDirectories.length !== 1) {
      throw new FileTransactionPreflightError(
        "CREATE_DIRECTORY_MODE_SCOPE_UNSUPPORTED",
        "A created-directory mode requires exactly one requested directory.",
      );
    }
    if (
      !Number.isInteger(createDirectoryMode) ||
      createDirectoryMode < 0 ||
      createDirectoryMode > 0o777
    ) {
      throw new FileTransactionPreflightError(
        "INVALID_DIRECTORY_MODE",
        `Invalid created-directory mode: ${createDirectoryMode}`,
      );
    }
  }
  const directoryPaths = new Set<string>();
  const directories: string[] = [];
  for (const directory of createDirectories) {
    const path = relativePath(directory);
    if (directoryPaths.has(path))
      throw new Error(`Duplicate transaction directory: ${path}`);
    directoryPaths.add(path);
  }
  const allowedMissingParents = new Set(
    [...directoryPaths].map((path) => resolve(root, ...path.split("/"))),
  );
  for (const path of directoryPaths) {
    const absolutePath = resolve(root, ...path.split("/"));
    await checkParents(root, absolutePath, allowedMissingParents);
    try {
      const details = await lstat(absolutePath);
      if (details.isSymbolicLink() || !details.isDirectory()) {
        throw new Error(
          `Transaction directory must be a real directory: ${path}`,
        );
      }
      throw new Error(
        `Transaction directory must be absent before creation: ${path}`,
      );
    } catch (error) {
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
    }
    directories.push(absolutePath);
  }
  const targetParents = changes.map(({ path }) =>
    dirname(resolve(root, ...relativePath(path).split("/"))),
  );
  for (const directory of directories) {
    if (
      !targetParents.some((targetParent) =>
        isAtOrBelow(directory, targetParent),
      )
    ) {
      const requestedRelativeDirectory = relative(root, directory)
        .split(sep)
        .join("/");
      throw new FileTransactionPreflightError(
        "CREATE_DIRECTORY_NOT_IMMEDIATE_PARENT",
        `A transaction-created directory must be an ancestor of a changed file parent: ${requestedRelativeDirectory}`,
      );
    }
  }
  directories.sort((left, right) => {
    const depthDifference = left.split(sep).length - right.split(sep).length;
    return (
      depthDifference ||
      compareRepositoryText(
        relative(root, left).split(sep).join("/"),
        relative(root, right).split(sep).join("/"),
      )
    );
  });
  let writableDirectory: TemporaryWritableDirectory | undefined;
  if (temporarilyWritableDirectory !== undefined) {
    const path = relativePath(temporarilyWritableDirectory.path);
    const expectedMode = temporarilyWritableDirectory.expectedMode;
    if (
      !Number.isInteger(expectedMode) ||
      expectedMode < 0 ||
      expectedMode > 0o777
    ) {
      throw new FileTransactionPreflightError(
        "INVALID_DIRECTORY_MODE",
        `Invalid expected directory mode for ${path}: ${expectedMode}`,
      );
    }
    const absolutePath = resolve(root, ...path.split("/"));
    if (directories.includes(absolutePath)) {
      throw new FileTransactionPreflightError(
        "TEMPORARY_DIRECTORY_SCOPE_UNSUPPORTED",
        "A transaction-created directory cannot also be temporarily writable.",
      );
    }
    await checkParents(root, absolutePath);
    const details = await lstat(absolutePath);
    if (details.isSymbolicLink() || !details.isDirectory()) {
      throw new Error(
        `Temporary write parent must be a real directory: ${path}`,
      );
    }
    if ((details.mode & 0o777) !== expectedMode) {
      throw new FileTransactionPreflightError(
        "TEMPORARY_DIRECTORY_MODE_CHANGED",
        `Directory mode changed after preflight: ${path}`,
      );
    }
    const containsExistingChange = changes.some((change) => {
      if (change.expected === null) return false;
      const relativeTarget = relative(
        absolutePath,
        resolve(root, ...relativePath(change.path).split("/")),
      );
      return (
        relativeTarget !== ".." &&
        !relativeTarget.startsWith(`..${sep}`) &&
        !isAbsolute(relativeTarget)
      );
    });
    if (!containsExistingChange) {
      throw new FileTransactionPreflightError(
        "TEMPORARY_DIRECTORY_SCOPE_UNSUPPORTED",
        `A temporarily writable directory must contain an existing changed file: ${path}`,
      );
    }
    writableDirectory = {
      absolutePath,
      expectedMode,
      writableMode: expectedMode | 0o700,
    };
  }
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
      throw new Error(
        `Invalid transaction file mode for ${path}: ${change.mode}`,
      );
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
      if (
        !(error instanceof Error && "code" in error && error.code === "ENOENT")
      )
        throw error;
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
    const noOp = existingContent !== null && existingContent === change.content;
    const action =
      existingContent === null
        ? "create"
        : change.content === null
          ? "delete"
          : "update";
    prepared.push({
      change,
      absolutePath,
      ...(originalMode !== undefined ? { originalMode } : {}),
      noOp,
      preview: { path, action, before: existingContent, after: change.content },
    });
  }
  return {
    prepared: prepared.sort((left, right) =>
      compareRepositoryText(left.preview.path, right.preview.path),
    ),
    directories,
    ...(createDirectoryMode !== undefined ? { createDirectoryMode } : {}),
    ...(writableDirectory !== undefined
      ? { temporarilyWritableDirectory: writableDirectory }
      : {}),
  };
}

async function assertTargetContent(
  root: string,
  entry: PreflightChange,
  expectedContent: string | null,
  changedMessage: string,
  allowedMissingParents?: ReadonlySet<string>,
): Promise<void> {
  await checkParents(root, entry.absolutePath, allowedMissingParents);
  let actualContent: string | null = null;
  try {
    const details = await lstat(entry.absolutePath);
    if (details.isSymbolicLink() || !details.isFile()) {
      throw new Error(
        `Mutation target changed type before commit: ${entry.preview.path}`,
      );
    }
    actualContent = await readFile(entry.absolutePath, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }
  if (actualContent !== expectedContent) {
    throw new Error(changedMessage);
  }
}

async function assertInstalledTarget(
  root: string,
  entry: PreflightChange,
  changedMessage: string,
): Promise<void> {
  await checkParents(root, entry.absolutePath);
  let details;
  try {
    details = await lstat(entry.absolutePath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new Error(changedMessage);
    }
    throw error;
  }
  if (
    details.isSymbolicLink() ||
    !details.isFile() ||
    entry.stageIdentity === undefined ||
    details.dev !== entry.stageIdentity.dev ||
    details.ino !== entry.stageIdentity.ino
  ) {
    throw new Error(changedMessage);
  }
  if ((await readFile(entry.absolutePath, "utf8")) !== entry.change.content) {
    throw new Error(changedMessage);
  }
}

async function assertTargetExpected(
  root: string,
  entry: PreflightChange,
  allowedMissingParents?: ReadonlySet<string>,
): Promise<void> {
  await assertTargetContent(
    root,
    entry,
    entry.change.expected,
    `File changed after preflight: ${entry.preview.path}`,
    allowedMissingParents,
  );
}

async function assertDirectoriesAbsent(
  root: string,
  directories: readonly string[],
): Promise<void> {
  const allowedMissingParents = new Set(directories);
  for (const directory of directories) {
    await checkParents(root, directory, allowedMissingParents);
    try {
      await lstat(directory);
      const path = relative(root, directory).split(sep).join("/");
      throw new Error(
        `Transaction directory must be absent before creation: ${path}`,
      );
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        continue;
      throw error;
    }
  }
}

async function assertCreatedDirectories(
  root: string,
  directories: readonly CreatedDirectory[],
): Promise<void> {
  for (const directory of directories) {
    await checkParents(root, directory.absolutePath);
    const details = await lstat(directory.absolutePath);
    if (
      details.isSymbolicLink() ||
      !details.isDirectory() ||
      directory.identity === undefined ||
      details.dev !== directory.identity.dev ||
      details.ino !== directory.identity.ino ||
      !directory.allowedModes.has(details.mode & 0o777)
    ) {
      throw new Error(
        `Transaction-created directory changed after preflight: ${directory.absolutePath}`,
      );
    }
  }
}

async function discardStages(
  root: string,
  prepared: readonly PreflightChange[],
): Promise<Array<{ readonly path: string; readonly error: unknown }>> {
  const stages = prepared.flatMap((entry) =>
    entry.stagePath ? [{ entry, path: entry.stagePath }] : [],
  );
  const results = await Promise.allSettled(
    stages.map(async ({ entry, path }) => {
      await checkParents(root, path);
      await rm(path, { force: true });
      entry.stagePath = undefined;
    }),
  );
  return results.flatMap((result, index) =>
    result.status === "rejected"
      ? [{ path: stages[index]!.path, error: result.reason }]
      : [],
  );
}

async function defaultProbeHardLinkSupport(
  directoryPath: string,
): Promise<void> {
  const sourcePath = join(directoryPath, `.codex-${randomUUID()}.probe`);
  const linkedPath = `${sourcePath}.link`;
  let sourceCreated = false;
  let linkedCreated = false;
  let probeError: unknown;
  try {
    await writeFile(sourcePath, "probe", { flag: "wx", mode: 0o600 });
    sourceCreated = true;
    await link(sourcePath, linkedPath);
    linkedCreated = true;
  } catch (error) {
    probeError = error;
  }
  const cleanupErrors: unknown[] = [];
  if (linkedCreated) {
    try {
      await rm(linkedPath);
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (sourceCreated) {
    try {
      await rm(sourcePath);
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      [...(probeError !== undefined ? [probeError] : []), ...cleanupErrors],
      `Could not clean hard-link capability probe in ${directoryPath}.`,
    );
  }
  if (probeError !== undefined) throw probeError;
}

function isUnsupportedHardLinkError(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return [
    "ENOTSUP",
    "EOPNOTSUPP",
    "ENOSYS",
    "EPERM",
    "EXDEV",
    "EMLINK",
  ].includes(String(error.code));
}

/**
 * Stage a validated file set, move originals to backups, then install stages and restore backups
 * with exclusive same-directory hard links. Those links fail if another writer creates the target
 * in the gap after an absence check, avoiding overwrite. Caught commit failures trigger best-effort
 * rollback. A process crash or power loss between path changes is not crash-atomic; this helper has
 * no journal.
 * Opt-in absent parent directories must be explicitly listed, including missing ancestors. They
 * are created parent-first after preflight and removed child-first on rollback only when empty;
 * concurrent content makes rollback incomplete and is preserved. Requested directory modes apply
 * to a single created directory after file installs; a chmod failure triggers best-effort rollback.
 */
export async function applyFileTransaction(
  rootDirectory: string,
  changes: readonly FileChange[],
  options: {
    readonly dryRun?: boolean;
    /**
     * Optionally create absent repository-relative directories transactionally. List every missing
     * ancestor, each as an ancestor of a changed file's parent. Directories are created parent-first
     * and removed child-first on rollback.
     */
    readonly createDirectories?: readonly string[];
    /** Final mode for one requested new directory, applied after file installs. */
    readonly createDirectoryMode?: number;
    /** Existing directory to make owner-writable during commit, then restore to its expected mode. */
    readonly temporarilyWritableDirectory?: {
      readonly path: string;
      readonly expectedMode: number;
    };
    /** Replace the same-directory rename operation to verify rollback behavior. */
    readonly renameFile?: FileTransactionRename;
    /** Replace the exclusive same-directory link used for staged installs and backup restores. */
    readonly linkFile?: FileTransactionLink;
    /** Override the hard-link capability probe for tests; receives each absolute target parent. */
    readonly probeHardLinkSupport?: FileTransactionHardLinkProbe;
    /** Replace final created-directory chmod to verify rollback after mode-application failures. */
    readonly chmodDirectory?: FileTransactionDirectoryChmod;
    /** Replace backup removal to verify that cleanup errors do not hide committed writes. */
    readonly removeBackup?: FileTransactionRemove;
    /**
     * Recheck read-only inputs after preflight/staging, before and after each install, and before
     * commit cleanup. Callers must exclude transaction targets whose expected bytes are checked
     * separately by this transaction. Snapshot drift aborts and rolls back caught renames.
     */
    readonly assertReadSnapshot?: () => Promise<void>;
  } = {},
): Promise<FileTransactionResult> {
  const root = resolve(rootDirectory);
  const rootDetails = await lstat(root);
  if (rootDetails.isSymbolicLink() || !rootDetails.isDirectory()) {
    throw new Error(
      `Transaction root must be a real directory: ${rootDirectory}`,
    );
  }
  const {
    prepared,
    directories,
    createDirectoryMode,
    temporarilyWritableDirectory,
  } = await preflight(
    root,
    changes,
    options.createDirectories ?? [],
    options.createDirectoryMode,
    options.temporarilyWritableDirectory,
  );
  const writes = prepared.filter(({ noOp }) => !noOp);
  const noOpTargets = prepared.filter(({ noOp }) => noOp);
  const allowedMissingParents = new Set(directories);
  const assertNoOpTargets = async () => {
    for (const entry of noOpTargets) await assertTargetExpected(root, entry);
  };
  await assertNoOpTargets();
  const preview = writes.map(({ preview: entry }) => entry);
  if (options.dryRun || writes.length === 0) {
    await options.assertReadSnapshot?.();
    await assertDirectoriesAbsent(root, directories);
    for (const entry of prepared) {
      await assertTargetExpected(root, entry, allowedMissingParents);
    }
    return { preview, written: false, cleanupWarnings: [] };
  }
  const renameFile = options.renameFile ?? rename;
  const linkFile = options.linkFile ?? link;
  const probeHardLinkSupport =
    options.probeHardLinkSupport ?? defaultProbeHardLinkSupport;
  const createdDirectories: CreatedDirectory[] = [];

  try {
    for (const directory of directories) {
      await checkParents(root, directory);
      if (createDirectoryMode !== undefined) {
        await mkdir(directory, { mode: 0o700 });
        const created: CreatedDirectory = {
          absolutePath: directory,
          allowedModes: new Set(),
        };
        createdDirectories.push(created);
        const details = await lstat(directory);
        if (details.isSymbolicLink() || !details.isDirectory()) {
          throw new Error(
            `Transaction-created directory changed type: ${directory}`,
          );
        }
        created.identity = { dev: details.dev, ino: details.ino };
        created.allowedModes.add(details.mode & 0o777);
        created.allowedModes.add(0o700);
        created.allowedModes.add(createDirectoryMode);
        await chmod(directory, 0o700);
      } else {
        await mkdir(directory);
        const created: CreatedDirectory = {
          absolutePath: directory,
          allowedModes: new Set(),
        };
        createdDirectories.push(created);
        const details = await lstat(directory);
        if (details.isSymbolicLink() || !details.isDirectory()) {
          throw new Error(
            `Transaction-created directory changed type: ${directory}`,
          );
        }
        created.identity = { dev: details.dev, ino: details.ino };
        created.allowedModes.add(details.mode & 0o777);
      }
    }
    await assertCreatedDirectories(root, createdDirectories);
    if (temporarilyWritableDirectory !== undefined) {
      await checkParents(root, temporarilyWritableDirectory.absolutePath);
      const details = await lstat(temporarilyWritableDirectory.absolutePath);
      if (
        details.isSymbolicLink() ||
        !details.isDirectory() ||
        (details.mode & 0o777) !== temporarilyWritableDirectory.expectedMode
      ) {
        throw new Error("Temporary write directory changed after preflight.");
      }
      await chmod(
        temporarilyWritableDirectory.absolutePath,
        temporarilyWritableDirectory.writableMode,
      );
    }
    for (const entry of writes) {
      if (entry.change.content === null) continue;
      await assertCreatedDirectories(root, createdDirectories);
      await checkParents(root, entry.absolutePath);
      entry.stagePath = `${entry.absolutePath}.codex-${randomUUID()}.tmp`;
      const stageMode = entry.originalMode ?? entry.change.mode;
      await writeFile(entry.stagePath, entry.change.content, {
        ...(stageMode !== undefined ? { mode: stageMode } : {}),
        flag: "wx",
      });
      if (stageMode !== undefined) await chmod(entry.stagePath, stageMode);
    }

    const targetParents = [
      ...new Set(writes.map(({ absolutePath }) => dirname(absolutePath))),
    ].sort(compareRepositoryText);
    for (const directoryPath of targetParents) {
      await checkParents(root, join(directoryPath, "hard-link-probe"));
      try {
        await probeHardLinkSupport(directoryPath);
      } catch (error) {
        if (!isUnsupportedHardLinkError(error)) throw error;
        const relativeDirectory = relative(root, directoryPath)
          .split(sep)
          .join("/");
        throw new FileTransactionPreflightError(
          "HARD_LINK_UNSUPPORTED",
          `Hard links are not supported in target directory ${relativeDirectory}.`,
        );
      }
    }

    await options.assertReadSnapshot?.();
    await assertCreatedDirectories(root, createdDirectories);
    for (const entry of prepared) await assertTargetExpected(root, entry);

    for (const entry of writes) {
      await options.assertReadSnapshot?.();
      await assertCreatedDirectories(root, createdDirectories);
      await assertNoOpTargets();
      await assertTargetExpected(root, entry);
      if (entry.change.expected !== null) {
        const backupPath = `${entry.absolutePath}.codex-${randomUUID()}.bak`;
        await renameFile(entry.absolutePath, backupPath);
        entry.backupPath = backupPath;
      }
      if (entry.stagePath) {
        const stageDetails = await lstat(entry.stagePath);
        if (stageDetails.isSymbolicLink() || !stageDetails.isFile()) {
          throw new Error(
            `Transaction stage must be a regular file: ${entry.preview.path}`,
          );
        }
        entry.stageIdentity = { dev: stageDetails.dev, ino: stageDetails.ino };
        await linkFile(entry.stagePath, entry.absolutePath);
        entry.installed = true;
      } else {
        entry.installed = true;
      }
      await options.assertReadSnapshot?.();
      await assertCreatedDirectories(root, createdDirectories);
      await assertNoOpTargets();
    }

    if (createDirectoryMode !== undefined) {
      const directory = directories[0]!;
      await checkParents(root, directory);
      const details = await lstat(directory);
      if (
        details.isSymbolicLink() ||
        !details.isDirectory() ||
        (details.mode & 0o777) !== 0o700
      ) {
        throw new Error(
          `Transaction-created directory changed before mode application: ${directory}`,
        );
      }
      await (options.chmodDirectory ?? chmod)(directory, createDirectoryMode);
      const applied = await lstat(directory);
      if (
        applied.isSymbolicLink() ||
        !applied.isDirectory() ||
        (applied.mode & 0o777) !== createDirectoryMode
      ) {
        throw new Error(
          `Could not apply requested directory mode to ${directory}.`,
        );
      }
    }
    await options.assertReadSnapshot?.();
    await assertCreatedDirectories(root, createdDirectories);
    await assertNoOpTargets();
  } catch (cause) {
    const rollbackErrors: unknown[] = [];
    for (const directory of [...createdDirectories].reverse()) {
      try {
        await checkParents(root, directory.absolutePath);
        const details = await lstat(directory.absolutePath);
        if (details.isSymbolicLink() || !details.isDirectory()) {
          throw new Error(
            `Transaction-created directory changed type: ${directory.absolutePath}`,
          );
        }
        if (
          directory.identity === undefined ||
          details.dev !== directory.identity.dev ||
          details.ino !== directory.identity.ino
        ) {
          throw new Error(
            `Transaction-created directory identity changed: ${directory.absolutePath}`,
          );
        }
        if (!directory.allowedModes.has(details.mode & 0o777)) {
          throw new Error(
            `Transaction-created directory mode changed: ${directory.absolutePath}`,
          );
        }
        await chmod(directory.absolutePath, 0o700);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          continue;
        rollbackErrors.push(error);
      }
    }
    if (temporarilyWritableDirectory !== undefined) {
      try {
        await checkParents(root, temporarilyWritableDirectory.absolutePath);
        const details = await lstat(temporarilyWritableDirectory.absolutePath);
        const mode = details.mode & 0o777;
        if (
          details.isSymbolicLink() ||
          !details.isDirectory() ||
          (mode !== temporarilyWritableDirectory.expectedMode &&
            mode !== temporarilyWritableDirectory.writableMode)
        ) {
          throw new Error("Temporary write directory changed before rollback.");
        }
        await chmod(
          temporarilyWritableDirectory.absolutePath,
          temporarilyWritableDirectory.writableMode,
        );
      } catch (error) {
        rollbackErrors.push(error);
      }
    }
    for (const entry of [...prepared].reverse()) {
      let safeToRestoreBackup = true;
      if (entry.installed && entry.change.content !== null) {
        try {
          await assertInstalledTarget(
            root,
            entry,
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
          await linkFile(entry.backupPath, entry.absolutePath);
          await rm(entry.backupPath);
          entry.backupPath = undefined;
        } catch (error) {
          rollbackErrors.push(error);
        }
      }
    }
    rollbackErrors.push(
      ...(await discardStages(root, prepared)).map(({ error }) => error),
    );
    if (temporarilyWritableDirectory !== undefined) {
      try {
        await checkParents(root, temporarilyWritableDirectory.absolutePath);
        const details = await lstat(temporarilyWritableDirectory.absolutePath);
        if (
          details.isSymbolicLink() ||
          !details.isDirectory() ||
          (details.mode & 0o777) !== temporarilyWritableDirectory.writableMode
        ) {
          throw new Error("Temporary write directory changed during rollback.");
        }
        await chmod(
          temporarilyWritableDirectory.absolutePath,
          temporarilyWritableDirectory.expectedMode,
        );
      } catch (error) {
        rollbackErrors.push(error);
      }
    }
    for (const directory of [...createdDirectories].reverse()) {
      try {
        await checkParents(root, directory.absolutePath);
        const details = await lstat(directory.absolutePath);
        if (details.isSymbolicLink() || !details.isDirectory()) {
          throw new Error(
            `Transaction-created directory changed type: ${directory.absolutePath}`,
          );
        }
        if (
          directory.identity === undefined ||
          details.dev !== directory.identity.dev ||
          details.ino !== directory.identity.ino
        ) {
          throw new Error(
            `Transaction-created directory identity changed: ${directory.absolutePath}`,
          );
        }
        await rmdir(directory.absolutePath);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          continue;
        rollbackErrors.push(
          new Error(
            `Could not remove transaction-created directory ${directory.absolutePath}; preserving its content.`,
            { cause: error },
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

  const stageCleanupFailures = await discardStages(root, prepared);
  const removeBackup =
    options.removeBackup ?? ((path: string) => rm(path, { force: true }));
  const backups = prepared.filter((entry) => entry.backupPath);
  const cleanupResults = await Promise.allSettled(
    backups.map((entry) => removeBackup(entry.backupPath!)),
  );
  const cleanupWarnings = [
    ...stageCleanupFailures.map(
      ({ path, error }) =>
        `Committed file transaction, but could not remove stage ${path}: ${error instanceof Error ? error.message : String(error)}`,
    ),
    ...cleanupResults.flatMap((result, index) =>
      result.status === "rejected"
        ? [
            `Committed ${backups[index]!.preview.path}, but could not remove backup ${backups[index]!.backupPath}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`,
          ]
        : [],
    ),
  ];
  if (temporarilyWritableDirectory !== undefined) {
    try {
      await checkParents(root, temporarilyWritableDirectory.absolutePath);
      const details = await lstat(temporarilyWritableDirectory.absolutePath);
      if (
        details.isSymbolicLink() ||
        !details.isDirectory() ||
        (details.mode & 0o777) !== temporarilyWritableDirectory.writableMode
      ) {
        throw new Error(
          "Temporary write directory changed before mode restoration.",
        );
      }
      await chmod(
        temporarilyWritableDirectory.absolutePath,
        temporarilyWritableDirectory.expectedMode,
      );
    } catch (error) {
      cleanupWarnings.push(
        `Committed file transaction, but could not restore directory mode for ${temporarilyWritableDirectory.absolutePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return { preview, written: true, cleanupWarnings };
}

export type FileTransactionOptions = NonNullable<
  Parameters<typeof applyFileTransaction>[2]
>;
