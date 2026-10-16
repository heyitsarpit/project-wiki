import { mkdir, writeFile as writeFileRaw } from "node:fs/promises";
import { dirname } from "node:path";

/** Create the canonical index parent when arranging repository fixtures. */
export async function writeFile(
  ...args: Parameters<typeof writeFileRaw>
): Promise<void> {
  const path = args[0];
  if (typeof path === "string" && /[\\/]workflow[\\/]spec\.index$/.test(path)) {
    await mkdir(dirname(path), { recursive: true });
  }
  await writeFileRaw(...args);
}
