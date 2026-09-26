/** Compare repository paths, identifiers, and diagnostic text without locale collation. */
export function compareRepositoryText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
