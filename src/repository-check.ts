import { validateRepository } from "./repository-graph.js";
import type { RepositoryDiagnostic, RepositoryDiscovery } from "./repository.js";
import { compareRepositoryText } from "./repository-order.js";

/** Stable, structured result of checking one discovered repository snapshot. */
export interface RepositoryCheckResult {
  readonly ok: boolean;
  readonly diagnostics: readonly RepositoryDiagnostic[];
}

function compareDiagnostics(left: RepositoryDiagnostic, right: RepositoryDiagnostic): number {
  return (
    compareRepositoryText(left.filePath, right.filePath) ||
    left.line - right.line ||
    compareRepositoryText(left.code, right.code)
  );
}

/**
 * Aggregate artifact and graph validation with diagnostics supplied by repository-level checks,
 * such as the filesystem-backed spec.index check.
 */
export function buildRepositoryCheckResult(
  discovery: RepositoryDiscovery,
  repositoryDiagnostics: readonly RepositoryDiagnostic[] = [],
): RepositoryCheckResult {
  const diagnostics = [...validateRepository(discovery), ...repositoryDiagnostics].sort(
    compareDiagnostics,
  );
  return { ok: diagnostics.length === 0, diagnostics };
}
