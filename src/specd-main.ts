import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startSpecdServer } from "./specd-server.js";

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
