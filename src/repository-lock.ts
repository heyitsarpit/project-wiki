import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

import { Effect } from "effect";

const retryDelayMs = 25;

function stateHome(): string {
  const configured = process.env.XDG_STATE_HOME;
  return configured && isAbsolute(configured)
    ? configured
    : join(homedir(), ".local", "state");
}

function flockAsync(
  fileDescriptor: number,
  operation: "exnb" | "un",
): Promise<void> {
  return import("fs-ext").then(
    ({ flock }) =>
      new Promise((resolve, reject) => {
        flock(fileDescriptor, operation, (error) => {
          if (error) reject(error);
          else resolve();
        });
      }),
  );
}

function isContended(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error))
    return false;
  const code = error.code;
  return code === "EAGAIN" || code === "EWOULDBLOCK";
}

function asUnknown(error: unknown): unknown {
  return error;
}

function lockFilePath(rootPath: string): string {
  const key = createHash("sha256").update(rootPath).digest("hex");
  return join(stateHome(), "workflow", "locks", `${key}.lock`);
}

async function prepareLockPath(path: string): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const details = await lstat(directory);
  if (details.isSymbolicLink() || !details.isDirectory()) {
    throw new Error("Workflow lock directory must be a real directory.");
  }
  await chmod(directory, 0o700);
}

function waitForLock(
  fileDescriptor: number,
  onContended?: () => void,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    let retryDelay = retryDelayMs;
    while (true) {
      const result = yield* Effect.matchEffect(
        Effect.tryPromise({
          try: () => flockAsync(fileDescriptor, "exnb"),
          catch: asUnknown,
        }),
        {
          onFailure: (error) =>
            Effect.succeed({ acquired: false as const, error }),
          onSuccess: () => Effect.succeed({ acquired: true as const }),
        },
      );
      if (result.acquired) return;
      if (!isContended(result.error)) return yield* Effect.fail(result.error);
      if (onContended) yield* Effect.sync(onContended);
      yield* Effect.sleep(retryDelay);
      retryDelay = Math.min(retryDelay * 2, 250);
    }
  });
}

export interface RepositoryLockOptions {
  readonly signal?: AbortSignal;
  /** Called after a non-blocking OS lock attempt confirms another writer owns the lock. */
  readonly onContended?: () => void;
}

/**
 * Run one state-derived repository operation under a per-user OS writer lock.
 * The caller must invoke this before discovery or capturing a source snapshot.
 */
export function withRepositoryLock<A>(
  rootDirectory: string,
  operation: () => Promise<A>,
  options: RepositoryLockOptions = {},
): Promise<A> {
  const program = Effect.scoped(
    Effect.gen(function* () {
      const canonicalRoot = yield* Effect.tryPromise({
        try: () => realpath(rootDirectory),
        catch: asUnknown,
      });
      const path = lockFilePath(canonicalRoot);
      yield* Effect.tryPromise({
        try: () => prepareLockPath(path),
        catch: asUnknown,
      });

      const noFollow = constants.O_NOFOLLOW ?? 0;
      const handle = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            open(path, constants.O_CREAT | constants.O_RDWR | noFollow, 0o600),
          catch: asUnknown,
        }),
        (file) =>
          Effect.promise(async () => {
            try {
              await file.close();
            } catch {
              // Closing the descriptor is the final OS release guarantee; the process also
              // releases flock state automatically if it exits before this finalizer runs.
            }
          }),
      );

      const fileDetails = yield* Effect.tryPromise({
        try: () => lstat(path),
        catch: asUnknown,
      });
      if (fileDetails.isSymbolicLink() || !fileDetails.isFile()) {
        return yield* Effect.fail(
          new Error("Workflow lock path must be a regular file."),
        );
      }

      yield* Effect.acquireRelease(
        waitForLock(handle.fd, options.onContended),
        () =>
          Effect.promise(async () => {
            try {
              await flockAsync(handle.fd, "un");
            } catch {
              // Closing the scoped descriptor below still releases the kernel lock.
            }
          }),
        { interruptible: true },
      );

      // Cancellation applies while waiting for the lock. Once admitted, finish the mutation
      // before unlocking; otherwise a non-cancellable filesystem promise could keep writing
      // after another writer enters the repository.
      return yield* Effect.uninterruptible(
        Effect.tryPromise({ try: operation, catch: asUnknown }),
      );
    }),
  );
  return Effect.runPromise(program, { signal: options.signal });
}
