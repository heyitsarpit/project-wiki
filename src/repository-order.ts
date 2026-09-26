/** Compare repository paths, identifiers, and diagnostic text without locale collation. */
export function compareRepositoryText(left: string, right: string): number {
  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < left.length && rightIndex < right.length) {
    const leftScalar = left.codePointAt(leftIndex)!;
    const rightScalar = right.codePointAt(rightIndex)!;
    if (leftScalar !== rightScalar) return leftScalar < rightScalar ? -1 : 1;
    leftIndex += leftScalar > 0xffff ? 2 : 1;
    rightIndex += rightScalar > 0xffff ? 2 : 1;
  }
  return leftIndex < left.length ? 1 : rightIndex < right.length ? -1 : 0;
}
