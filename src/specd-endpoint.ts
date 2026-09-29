import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

export type SpecdTransport = "unix" | "pipe";

export interface ResolvedSpecdEndpoint {
  readonly root: string;
  readonly address: string;
  readonly transport: SpecdTransport;
  readonly directory?: string;
  readonly lockPath?: string;
  readonly lockAddress?: string;
}

function userIdentity(): string {
  const identity =
    process.getuid?.()?.toString() ?? process.env.USERNAME ?? "user";
  return createHash("sha256").update(identity).digest("hex").slice(0, 12);
}

function canonicalRoot(root: string): Promise<string> {
  return realpath(root).then((resolved) =>
    process.platform === "win32"
      ? win32.normalize(resolved).replaceAll("/", "\\").toLowerCase()
      : resolved,
  );
}

export async function resolveSpecdEndpoint(
  rootDirectory: string,
): Promise<ResolvedSpecdEndpoint> {
  const root = await canonicalRoot(rootDirectory);
  const rootHash = createHash("sha256").update(root).digest("hex").slice(0, 24);
  const user = userIdentity();
  if (process.platform === "win32") {
    return {
      root,
      transport: "pipe",
      address: `\\\\.\\pipe\\specd-${user}-${rootHash}`,
      // A separate named-pipe reservation serializes startup for this root.
      lockAddress: `\\\\.\\pipe\\specd-lock-${user}-${rootHash}`,
    };
  }

  const base = await realpath(tmpdir());
  const directory = join(base, `.s-${user.slice(0, 8)}`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let details = await lstat(directory);
  if (
    details.isSymbolicLink() ||
    !details.isDirectory() ||
    (process.getuid && details.uid !== process.getuid())
  ) {
    throw new Error(
      "specd runtime directory must be a private directory owned by the current user.",
    );
  }
  await chmod(directory, 0o700);
  details = await lstat(directory);
  if (
    details.isSymbolicLink() ||
    !details.isDirectory() ||
    (details.mode & 0o077) !== 0
  ) {
    throw new Error("specd runtime directory must have mode 0700.");
  }

  const address = join(directory, `${rootHash}.sock`);
  // macOS sun_path allows 103 UTF-8 bytes; this conservative bound also fits Linux.
  if (Buffer.byteLength(address, "utf8") > 103) {
    throw new Error(
      "specd Unix socket path exceeds the 103-byte portable limit.",
    );
  }
  return {
    root,
    address,
    transport: "unix",
    directory,
    lockPath: join(directory, `${rootHash}.lock`),
  };
}

export async function specdEndpointForRoot(
  rootDirectory: string,
): Promise<string> {
  return (await resolveSpecdEndpoint(rootDirectory)).address;
}
