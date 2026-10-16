import { planIdFromRepositoryPath } from "./workflow-artifacts.js";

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

/** Repository-relative Plan location; identity is checked when its ID is available. */
export function validRepositoryPlanPath(path: string, id?: string): boolean {
  const pathId = planIdFromRepositoryPath(path);
  return pathId !== undefined && (id === undefined || pathId === id);
}
