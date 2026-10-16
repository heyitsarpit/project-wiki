import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  checkRepositoryWithSourceSnapshot,
  readCheckedRepositorySnapshot,
  type CheckedRepositorySnapshot,
} from "./checked-repository.js";
import {
  applyFileTransaction,
  type FileChange,
  type FileTransactionOptions,
  type FileTransactionResult,
} from "./file-transaction.js";
import {
  assertRepositorySourceChanges,
  captureRepositorySourceSnapshot,
  type RepositoryArtifactCodecObserver,
  type RepositorySourceSnapshot,
} from "./repository-discovery.js";
import {
  withRepositoryLock,
  type RepositoryLockOptions,
} from "./repository-lock.js";

export type RepositoryMutationStage =
  | "lock-acquired"
  | "snapshot-captured"
  | "checked-admitted"
  | "proposal-built"
  | "validated"
  | "transaction-applied"
  | "postcondition-verified";

export interface RepositoryMutationObserver {
  readonly onStage?: (stage: RepositoryMutationStage) => void;
}

export interface RepositoryMutationContext {
  readonly root: string;
  readonly sourceSnapshot: RepositorySourceSnapshot;
  readonly checkedSnapshot: CheckedRepositorySnapshot;
}

export interface RepositoryMutationProposal<Result> {
  readonly changes: readonly FileChange[];
  readonly dryRun?: boolean;
  readonly transactionOptions?: Omit<
    FileTransactionOptions,
    "assertReadSnapshot" | "dryRun"
  >;
  /** Additional source-side state, such as workflow/spec.index, guarded at transaction boundaries. */
  readonly assertReadSnapshot?: () => Promise<void>;
  /** Validate the complete proposed repository view before any target is staged. */
  readonly validate: (
    context: RepositoryMutationContext,
    changes: readonly FileChange[],
  ) => Promise<void>;
  /** Verify route-specific postconditions and return the operation result. */
  readonly postcondition: (
    context: RepositoryMutationContext,
    transaction: FileTransactionResult,
    changes: readonly FileChange[],
  ) => Promise<Result>;
}

export interface ExecuteRepositoryMutationOptions {
  readonly observer?: RepositoryMutationObserver;
  readonly artifactObserver?: RepositoryArtifactCodecObserver;
  readonly lockOptions?: RepositoryLockOptions;
}

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function assertMutationTargets(
  root: string,
  changes: readonly FileChange[],
  transaction: FileTransactionResult,
): Promise<void> {
  for (const change of changes) {
    const absolutePath = resolve(root, ...change.path.split("/"));
    let actual: string | null = null;
    try {
      const details = await lstat(absolutePath);
      if (details.isSymbolicLink() || !details.isFile()) {
        throw new Error(
          `Mutation target changed type after transaction: ${change.path}`,
        );
      }
      actual = await readFile(absolutePath, "utf8");
    } catch (error) {
      if (!isNodeError(error, "ENOENT")) throw error;
    }
    const expected = transaction.written ? change.content : change.expected;
    if (actual !== expected) {
      throw new Error(`Mutation postcondition failed for ${change.path}.`);
    }
  }
}

/**
 * Coordinate one checked repository mutation. Route code constructs and validates a pure
 * proposal; this boundary owns the lock, single captured source snapshot, checked admission,
 * guarded transaction, and postcondition checks.
 */
export function executeRepositoryMutation<Result>(
  rootDirectory: string,
  propose: (
    context: RepositoryMutationContext,
  ) => Promise<RepositoryMutationProposal<Result>>,
  options: ExecuteRepositoryMutationOptions = {},
): Promise<Result> {
  const root = resolve(rootDirectory);
  const observe = (stage: RepositoryMutationStage) =>
    options.observer?.onStage?.(stage);

  return withRepositoryLock(
    root,
    async () => {
      observe("lock-acquired");
      const captured = await captureRepositorySourceSnapshot(root);
      observe("snapshot-captured");
      const checkedSnapshot = await checkRepositoryWithSourceSnapshot(
        root,
        captured,
        options.artifactObserver,
      );
      const checkedData = readCheckedRepositorySnapshot(checkedSnapshot);
      if (!checkedData) {
        throw new Error("Mutation coordinator received an unchecked snapshot.");
      }
      const context: RepositoryMutationContext = Object.freeze({
        root,
        sourceSnapshot: checkedData.sourceSnapshot,
        checkedSnapshot,
      });
      observe("checked-admitted");

      const proposal = await propose(context);
      const changes = Object.freeze(
        proposal.changes.map((change) => Object.freeze({ ...change })),
      );
      observe("proposal-built");
      await proposal.validate(context, changes);
      observe("validated");

      const assertReadSnapshot = async () => {
        await proposal.assertReadSnapshot?.();
        await assertRepositorySourceChanges(
          root,
          context.sourceSnapshot,
          changes,
        );
      };
      const transaction = await applyFileTransaction(root, changes, {
        ...proposal.transactionOptions,
        dryRun: proposal.dryRun,
        assertReadSnapshot,
      });
      observe("transaction-applied");
      await proposal.assertReadSnapshot?.();
      await assertRepositorySourceChanges(
        root,
        context.sourceSnapshot,
        changes,
      );
      await assertMutationTargets(root, changes, transaction);
      const result = await proposal.postcondition(
        context,
        transaction,
        changes,
      );
      observe("postcondition-verified");
      return result;
    },
    options.lockOptions,
  );
}
