import type { RepositoryDiagnostic } from "./repository-discovery.js";
import {
  diagnosticLines,
  uniqueDiagnostics,
} from "./workflow-cli/diagnostics.js";

export const CREATE_REFUSAL_MESSAGE = "Workflow artifact creation was refused.";

export class CreateRefusal extends Error {
  constructor(
    message = CREATE_REFUSAL_MESSAGE,
    readonly diagnostics: readonly RepositoryDiagnostic[] = [],
  ) {
    super(message);
    this.name = "CreateRefusal";
  }
}

export function createIdentityMismatchDiagnostic(
  kind: "plan" | "Epic" | "Spec",
  filePath: string,
  requestId: string,
  sourceId: string,
  line: number,
  span?: { readonly start: number; readonly end: number },
): RepositoryDiagnostic {
  return {
    code: "CREATE_ID_MISMATCH",
    filePath,
    line,
    message: `Source ${kind} ID ${sourceId} does not match request ID ${requestId}.`,
    ...(span ? { start: span.start, end: span.end } : {}),
  };
}

export function formatCreateRefusalDiagnostics(
  diagnostics: readonly RepositoryDiagnostic[],
): string {
  const unique = uniqueDiagnostics(diagnostics);
  const noun = unique.length === 1 ? "diagnostic" : "diagnostics";
  return `Repository check found ${unique.length} ${noun}:\n${diagnosticLines(unique)}`;
}

/**
 * Write a refused create: with `json`, one `{ ok: false }` result on stdout;
 * otherwise its diagnostics (or message) on stderr.
 */
export function writeCreateRefusal(
  error: {
    readonly message: string;
    readonly diagnostics?: readonly RepositoryDiagnostic[];
  },
  json: boolean,
): void {
  if (json) {
    process.stdout.write(
      `${JSON.stringify({
        ok: false,
        command: "create",
        error: {
          message: error.message,
          diagnostics: uniqueDiagnostics(error.diagnostics ?? []),
        },
      })}\n`,
    );
    return;
  }
  if (error.diagnostics?.length) {
    process.stderr.write(formatCreateRefusalDiagnostics(error.diagnostics));
  } else if (error.message !== CREATE_REFUSAL_MESSAGE) {
    process.stderr.write(`${error.message}\n`);
  }
}
