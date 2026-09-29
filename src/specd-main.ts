import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startSpecdServer } from "./specd-server.js";

async function main(): Promise<void> {
  const noWatch = process.argv[2] === "--no-watch";
  const root = process.argv[noWatch ? 3 : 2];
  if (!root) {
    process.stderr.write(
      "Usage: node dist/specd-main.js [--no-watch] <repository-root>\n",
    );
    process.exitCode = 2;
    return;
  }
  try {
    const server = await startSpecdServer(root, { startWatching: !noWatch });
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
