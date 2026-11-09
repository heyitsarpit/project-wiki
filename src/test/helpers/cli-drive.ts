import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type test from "node:test";

import { createWorkflowApplicationService } from "../../workflow-application.js";
import { runWorkflowCli } from "../../workflow-cli.js";
import { writeFile } from "./index-file.js";

const service = createWorkflowApplicationService();

export async function cli(args: readonly string[], now?: () => Date) {
  let stdout = "";
  let stderr = "";
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
    return true;
  }) as typeof process.stderr.write;
  try {
    const status = await runWorkflowCli(args, {
      applicationService: service,
      ...(now === undefined ? {} : { now }),
    });
    return { status, stdout, stderr };
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
}

export async function repository(
  t: test.TestContext,
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-drive-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  for (const [path, contents] of Object.entries({
    "workflow/spec.index": "",
    ...files,
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), contents, "utf8");
  }
  return root;
}
