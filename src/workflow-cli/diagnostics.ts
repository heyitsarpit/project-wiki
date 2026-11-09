interface Diagnostic {
  readonly filePath?: string;
  readonly line?: number;
  readonly code: string;
  readonly message: string;
  /** The `--set`, `--text` or `--file` flag the diagnostic is about, when a write names it. */
  readonly field?: string;
}

/** Each diagnostic once, in first-seen order. */
export function uniqueDiagnostics<T extends Diagnostic>(
  diagnostics: readonly T[],
): T[] {
  const seen = new Set<string>();
  return diagnostics.filter((diagnostic) => {
    const key = [
      diagnostic.filePath,
      diagnostic.line,
      diagnostic.code,
      diagnostic.message,
      diagnostic.field,
    ].join("\u0000");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * `PATH:LINE: CODE: message`, or `PATH (--set FIELD): CODE: message` when a
 * flag is named; a line without a file is left out.
 */
export function formatDiagnostic(diagnostic: Diagnostic): string {
  const path = diagnostic.filePath ?? "";
  const place =
    diagnostic.field !== undefined
      ? `${path ? `${path} ` : ""}(${diagnostic.field})`
      : path && diagnostic.line !== undefined
        ? `${path}:${diagnostic.line}`
        : path;
  return `${place ? `${place}: ` : ""}${diagnostic.code}: ${diagnostic.message}`;
}

/** Diagnostic lines, each once. */
export function diagnosticLines(diagnostics: readonly Diagnostic[]): string {
  return uniqueDiagnostics(diagnostics)
    .map((diagnostic) => `${formatDiagnostic(diagnostic)}\n`)
    .join("");
}

/**
 * A refusal's message then its diagnostics, each once; the message is left out
 * when it only repeats one of the diagnostics.
 */
export function refusalText(
  message: string,
  diagnostics: readonly Diagnostic[],
): string {
  const repeats = diagnostics.some(
    (diagnostic) => diagnostic.message === message,
  );
  return `${repeats ? "" : `${message}\n`}${diagnosticLines(diagnostics)}`;
}
