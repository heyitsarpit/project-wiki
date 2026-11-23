import {
  readCheckedRepositorySnapshot,
} from "./checked-repository.js";
import type { FileChange } from "./file-transaction.js";
import { executeRepositoryMutation } from "./repository-mutation.js";
import { codeSpanLinks } from "./workflow-links.js";

export interface CodeSpanLinkFixResult {
  readonly fixed: number;
  readonly files: readonly string[];
}

/**
 * Write each code-span link without its backticks: `` `@task.V3.T109` `` becomes `@task.V3.T109`.
 *
 * When to use: `wk check --fix`. It takes the same spans `wk check` warns about, so what it changes and
 * what the warning names cannot differ.
 *
 * Details: one locked, guarded transaction over every file that changes; a file edited since the
 * snapshot was taken makes the whole fix fail, never half-apply.
 */
export function fixCodeSpanLinks(root: string): Promise<CodeSpanLinkFixResult> {
  return executeRepositoryMutation(root, async (context) => {
    const data = readCheckedRepositorySnapshot(context.checkedSnapshot);
    if (!data) throw new Error("Fix received an unchecked snapshot.");
    const byFile = new Map<string, ReturnType<typeof codeSpanLinks>>();
    for (const link of codeSpanLinks(data.discovery))
      byFile.set(link.filePath, [...(byFile.get(link.filePath) ?? []), link]);

    const changes: FileChange[] = [];
    let fixed = 0;
    for (const [path, links] of [...byFile].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      const before = context.sourceSnapshot.contents.get(path);
      if (before === undefined) continue;
      const lines = before.split("\n");
      // Right to left, so earlier columns on a line stay where they were.
      for (const link of [...links].sort(
        (a, b) => b.line - a.line || b.start - a.start,
      )) {
        const line = lines[link.line - 1]!;
        lines[link.line - 1] =
          line.slice(0, link.start) + link.target + line.slice(link.end);
        fixed += 1;
      }
      changes.push({ path, expected: before, content: lines.join("\n") });
    }
    return {
      changes,
      validate: async () => undefined,
      postcondition: async () => ({
        fixed,
        files: changes.map(({ path }) => path),
      }),
    };
  });
}
