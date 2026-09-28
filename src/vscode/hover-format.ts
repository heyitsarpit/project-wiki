/** Format a source-backed declaration preview with a Markdown-safe fence. */
export function formatDefinitionHover(
  path: string,
  line: number,
  contents: string,
): string {
  const longestBacktickRun = Array.from(
    contents.matchAll(/`+/g),
    ([run]) => run.length,
  ).reduce((longest, length) => Math.max(longest, length), 0);
  const fence = "`".repeat(Math.max(3, longestBacktickRun + 1));
  return `**${path}:${line}**\n\n${fence}code-spec\n${contents}\n${fence}`;
}
