export function validRepositorySpecPath(path: string): boolean {
  if (
    !path ||
    path.includes("\\") ||
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path)
  ) {
    return false;
  }
  const segments = path.split("/");
  if (
    !path.endsWith(".spec") ||
    segments.some(
      (segment) => !segment || segment === "." || segment === "..",
    ) ||
    segments.some(
      (segment) =>
        segment === ".git" || segment === "node_modules" || segment === "dist",
    )
  ) {
    return false;
  }
  return (
    path !== "src/language/generated" &&
    !path.startsWith("src/language/generated/") &&
    path !== "test/fixtures" &&
    !path.startsWith("test/fixtures/")
  );
}
