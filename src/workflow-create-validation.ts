import { isSpecPath } from "./records-dir.js";
import { isPrunedDirectory } from "./repository-path-policy.js";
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
    !isSpecPath(path) ||
    segments.some(
      (segment) => !segment || segment === "." || segment === "..",
    ) ||
    isPrunedDirectory(path)
  ) {
    return false;
  }
  return true;
}

/** Repository-relative Plan location; identity is checked when its ID is available. */
export function validRepositoryPlanPath(path: string, id?: string): boolean {
  const pathId = planIdFromRepositoryPath(path);
  return pathId !== undefined && (id === undefined || pathId === id);
}
