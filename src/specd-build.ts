import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The daemon module a build ships, with its modification time. */
export interface SpecdSource {
  readonly path: string;
  readonly mtimeMs: number;
}

/** The module file at `url` and its modification time now, or null when unreadable. */
export function sourceOfModule(url: string): SpecdSource | null {
  try {
    const path = resolve(fileURLToPath(url));
    return { path, mtimeMs: statSync(path).mtimeMs };
  } catch {
    return null;
  }
}

function packageRoot(url: string): string | undefined {
  let directory = dirname(fileURLToPath(url));
  while (true) {
    try {
      statSync(join(directory, "package.json"));
      return directory;
    } catch {
      const parent = dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
  }
}

/**
 * The daemon module of the build that contains the module at `url`, as it is
 * on disk now; null when this build ships none.
 */
export function ownDaemonSource(url: string): SpecdSource | null {
  const root = packageRoot(url);
  if (root === undefined) return null;
  return sourceOfModule(
    pathToFileURL(join(root, "dist", "specd-server.js")).href,
  );
}

/**
 * Whether a daemon runs exactly this build: the same daemon module file, not
 * rebuilt since the daemon started. A daemon that reports no source (an older
 * build) never matches.
 */
export function daemonIsCurrent(
  reported: unknown,
  own: SpecdSource | null,
): boolean {
  if (own === null || typeof reported !== "object" || reported === null)
    return false;
  const { path, mtimeMs } = reported as Partial<SpecdSource>;
  return path === own.path && mtimeMs === own.mtimeMs;
}
