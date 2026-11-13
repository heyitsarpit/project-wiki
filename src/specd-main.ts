import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startSpecdServer } from "./specd-server.js";

/**
 * An extension-owned daemon must not outlive the extension host that spawned it: after a reload
 * or reinstall the new host would otherwise find a stale daemon running the previous build.
 */
function watchParent(stop: () => void): void {
  const parent = process.ppid;
  const timer = setInterval(() => {
    let alive = process.ppid === parent;
    if (alive) {
      try {
        process.kill(parent, 0);
      } catch {
        alive = false;
      }
    }
    if (!alive) {
      clearInterval(timer);
      stop();
    }
  }, 2_000);
  timer.unref();
}

async function main(): Promise<void> {
  const arguments_ = process.argv.slice(2);
  const noWatch = arguments_.includes("--no-watch");
  const extensionChild = arguments_.includes("--extension-child");
  const root = arguments_.find((argument) => !argument.startsWith("--"));
  if (!root) {
    process.stderr.write(
      "Usage: node dist/specd-main.js [--no-watch] <repository-root>\n",
    );
    process.exitCode = 2;
    return;
  }
  try {
    const server = await startSpecdServer(root, {
      startWatching: !noWatch,
      extensionChild,
    });
    process.stdout.write(
      `${JSON.stringify({ ready: true, endpoint: server.endpoint })}\n`,
    );
    const stop = () => {
      void server.close().catch((error: unknown) => {
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`,
        );
        process.exitCode = 1;
      });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    if (extensionChild) watchParent(stop);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  await main();
}
