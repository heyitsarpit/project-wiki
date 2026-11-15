import { RECORDS_DIR, isSpecPath } from "./records-dir.js";
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import {
  checkProposedRepositoryWithSourceSnapshot,
  readCheckedRepositorySnapshot,
  type CheckedRepositorySnapshot,
} from "./checked-repository.js";
import { formatSpec } from "./formatter.js";
import { formatLogFile } from "./workflow-log-file.js";
import {
  overlayRepositorySourceSnapshot,
  type RepositoryDiagnostic,
  type RepositorySourceSnapshot,
} from "./repository-discovery.js";
import { proseLinkTokens } from "./workflow-links.js";
import {
  formatEpicLog,
  formatEpicTask,
  formatPhaseTasks,
  formatPlan,
  workflowTaskFileKind,
} from "./workflow-artifacts.js";
import type { FormattingOptions } from "./formatting-options.js";
import {
  resolveWorkflowDefinitionFromAnalysis,
  resolveWorkflowHoverFromAnalysis,
  type WorkflowDefinitionTarget,
} from "./vscode/definition.js";
import { formatDefinitionHover } from "./vscode/hover-format.js";
import {
  WorkflowDocumentAnalysisService,
  type DocumentAnalysis,
  type DocumentAnalysisDiagnostic,
  type DocumentPosition,
  type DocumentRange,
  type DocumentSemanticToken,
} from "./vscode/document-analysis.js";
import {
  formatOpenEndedStatusHover,
  openEndedStatusHoverFieldAt,
} from "./vscode/hover-values.js";
import type { WorkflowWorkspace } from "./workflow-workspace.js";
import { SpecdRpcError } from "./specd-protocol.js";

export interface SpecdEditorDocumentInput {
  readonly path: string;
  readonly version: number;
  readonly text: string;
}

export interface SpecdEditorAnalysis {
  readonly documentVersion: number | null;
  readonly workspaceVersion: number;
  readonly diagnostics: readonly DocumentAnalysisDiagnostic[];
  readonly semanticTokens: readonly DocumentSemanticToken[];
}

export interface SpecdEditorDefinitionInput {
  readonly path: string;
  readonly version?: number;
  readonly position: DocumentPosition;
}

export interface SpecdEditorDefinition {
  readonly documentVersion: number | null;
  readonly workspaceVersion: number;
  readonly target: WorkflowDefinitionTarget;
}

export interface SpecdEditorHoverInput extends SpecdEditorDefinitionInput {}

export interface SpecdEditorHover {
  readonly documentVersion: number | null;
  readonly workspaceVersion: number;
  readonly range: DocumentRange;
  readonly contents: string;
  readonly markdown: boolean;
}

export interface SpecdEditorFormatInput {
  readonly path: string;
  readonly version?: number;
  readonly tabSize: number;
}

export interface SpecdEditorFormatResult {
  readonly documentVersion: number | null;
  readonly text: string;
}

function diagnosticPosition(
  analysis: DocumentAnalysis,
  offset: number | undefined,
  lineNumber: number,
  end: boolean,
): DocumentPosition {
  const sourceLine =
    analysis.layout.lines.find(
      (line) =>
        offset !== undefined &&
        offset >= line.span.start &&
        offset <= line.span.end,
    ) ?? analysis.layout.lines[lineNumber - 1];
  if (!sourceLine) return { line: Math.max(0, lineNumber - 1), character: 0 };
  const character =
    offset === undefined
      ? end
        ? sourceLine.indentation.length + sourceLine.content.length
        : 0
      : Math.max(
          0,
          Math.min(
            offset - sourceLine.span.start,
            sourceLine.span.end - sourceLine.span.start,
          ),
        );
  return { line: sourceLine.number - 1, character };
}

const linkDiagnosticCodes = new Set([
  "UNRESOLVED_CODE_LINK",
  "UNRESOLVED_SKILL_LINK",
  "UNRESOLVED_PROSE_REFERENCE",
  "MALFORMED_PROSE_REFERENCE",
]);

/** The columns of the link a link diagnostic names, on the line it reports. */
function linkRange(
  analysis: DocumentAnalysis,
  diagnostic: RepositoryDiagnostic,
): DocumentRange | undefined {
  if (
    !linkDiagnosticCodes.has(diagnostic.code) ||
    diagnostic.start !== undefined
  )
    return undefined;
  const sourceLine = analysis.layout.lines[diagnostic.line - 1];
  if (!sourceLine) return undefined;
  const text = sourceLine.indentation + sourceLine.content;
  const token = proseLinkTokens(text)
    .filter(
      ({ text: written }) =>
        diagnostic.message.includes(` ${written}:`) ||
        diagnostic.message.includes(` ${written} `),
    )
    .sort((left, right) => right.text.length - left.text.length)[0];
  if (!token) return undefined;
  const line = sourceLine.number - 1;
  return {
    start: { line, character: token.start },
    end: { line, character: token.end },
  };
}

interface CodeLinkAt {
  readonly range: DocumentRange;
  readonly path: string;
  readonly line: number;
  readonly planned: boolean;
  readonly exists: boolean;
}

/**
 * The `code:` link under a position, resolved against the repository: the file it
 * names, the line it points at (`:LINE`, or the first line holding `#TEXT`), and
 * whether it is a planned file (`code:PATH?`) that need not exist yet.
 */
async function codeLinkAt(
  root: string,
  analysis: DocumentAnalysis,
  position: DocumentPosition,
): Promise<CodeLinkAt | undefined> {
  const sourceLine = analysis.layout.lines[position.line];
  if (!sourceLine) return undefined;
  const text = sourceLine.indentation + sourceLine.content;
  const token = proseLinkTokens(text).find(
    ({ kind, start, end }) =>
      kind === "code" &&
      position.character >= start &&
      position.character <= end,
  );
  if (!token) return undefined;
  const match = /^code:([^#:?]+)(\?)?(?::(\d+))?(?:#(.+))?$/.exec(token.text);
  if (!match) return undefined;
  const absolute = resolve(root, match[1]!);
  const inside = relative(root, absolute);
  if (!inside || inside.startsWith("..") || isAbsolute(match[1]!))
    return undefined;
  let line = match[3] === undefined ? 1 : Number(match[3]);
  let exists = false;
  try {
    const content = await readFile(absolute, "utf8");
    exists = true;
    if (match[4] !== undefined) {
      const found = content
        .split("\n")
        .findIndex((row) => row.includes(match[4]!));
      if (found >= 0) line = found + 1;
    }
  } catch {
    exists = false;
  }
  return {
    range: {
      start: { line: position.line, character: token.start },
      end: { line: position.line, character: token.end },
    },
    path: inside.split(sep).join("/"),
    line,
    planned: match[2] !== undefined,
    exists,
  };
}

interface OverlayDocument {
  readonly version: number;
  readonly text: string;
}

function isEditorPath(path: string): boolean {
  if (
    !path ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.startsWith("/") ||
    /^[A-Za-z]:/.test(path) ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    return false;
  if (isSpecPath(path)) return true;
  if (path.startsWith(`${RECORDS_DIR}/plans/`) && path.endsWith(".plan"))
    return true;
  if (
    (path.startsWith(`${RECORDS_DIR}/tasks/`) ||
      path.startsWith(`${RECORDS_DIR}/specs/`)) &&
    path.endsWith(".log")
  )
    return true;
  return path.startsWith(`${RECORDS_DIR}/tasks/`) && path.endsWith(".task");
}

function formatArtifact(source: string, path: string, tabSize: number): string {
  const options: FormattingOptions = {
    indentationWidth: tabSize === 2 ? 2 : 4,
  };
  const extension = extname(path).toLowerCase();
  let formatted: string | undefined;
  if (extension === ".log") {
    try {
      formatted = formatLogFile(source, path);
    } catch {
      formatted = undefined;
    }
  } else if (extension === ".spec") {
    formatted = formatSpec(source, undefined, options);
  } else if (
    extension === ".plan" &&
    path.startsWith(`${RECORDS_DIR}/plans/`)
  ) {
    formatted = formatPlan(source, path, options);
  } else if (
    extension === ".task" &&
    path.startsWith(`${RECORDS_DIR}/tasks/`)
  ) {
    formatted =
      workflowTaskFileKind(path) === "epic"
        ? formatEpicTask(source, path, options)
        : workflowTaskFileKind(path) === "epic-log"
          ? formatEpicLog(source, path, options)
          : formatPhaseTasks(source, path, options);
  }
  if (formatted === undefined || !source.includes("\r\n"))
    return formatted ?? source;
  return formatted.replace(/\n/g, "\r\n");
}

type CheckKind = "lookup" | "diagnostics";

interface CheckedCache {
  readonly workspaceVersion: number;
  readonly overlayRevision: number;
  readonly checked: Promise<CheckedRepositorySnapshot>;
}

/** Owns one connection's unsaved buffers and semantic editor requests. */
export class SpecdEditorSession {
  private readonly overlays = new Map<string, OverlayDocument>();
  private readonly analyses = new WorkflowDocumentAnalysisService();
  private overlayRevision = 0;
  /**
   * "lookup" serves definition and hover from the incrementally checked view (discovery only).
   * "diagnostics" serves analyze from a full proposed check, which also carries link diagnostics.
   */
  private readonly checkedCaches = new Map<CheckKind, CheckedCache>();

  constructor(private readonly workspace: WorkflowWorkspace) {}

  open(input: SpecdEditorDocumentInput): void {
    this.update(input, "opened");
  }

  change(input: SpecdEditorDocumentInput): void {
    this.update(input, "changed");
  }

  close(path: string, version: number): void {
    if (!isEditorPath(path) || !Number.isSafeInteger(version) || version < 0)
      throw new SpecdRpcError(
        -32602,
        "Invalid editor document close notification.",
      );
    const current = this.overlays.get(path);
    if (!current || version < current.version) return;
    this.overlays.delete(path);
    this.overlayRevision += 1;
    this.checkedCaches.clear();
    this.analyses.invalidate(this.uri(path));
  }

  async analyze(path: string, version?: number): Promise<SpecdEditorAnalysis> {
    const { analysis, documentVersion } = this.analysis(path, version);
    const checked = await this.checkedRepository("diagnostics");
    const checkedData = readCheckedRepositorySnapshot(checked);
    const diagnostics = [...analysis.diagnostics];
    for (const diagnostic of checkedData?.result.diagnostics ?? []) {
      if (diagnostic.filePath !== path) continue;
      if (
        diagnostics.some(
          (current) =>
            current.code === diagnostic.code &&
            current.line === diagnostic.line &&
            current.message === diagnostic.message,
        )
      )
        continue;
      diagnostics.push({
        ...diagnostic,
        severity: "error",
        range: linkRange(analysis, diagnostic) ?? {
          start: diagnosticPosition(
            analysis,
            diagnostic.start,
            diagnostic.line,
            false,
          ),
          end: diagnosticPosition(
            analysis,
            diagnostic.end,
            diagnostic.line,
            true,
          ),
        },
      });
    }
    return {
      documentVersion: documentVersion ?? null,
      workspaceVersion: this.workspace.version,
      diagnostics,
      semanticTokens: analysis.semanticTokens,
    };
  }

  async definition(
    input: SpecdEditorDefinitionInput,
  ): Promise<SpecdEditorDefinition | undefined> {
    const { analysis, documentVersion } = this.analysis(
      input.path,
      input.version,
    );
    const code = await codeLinkAt(
      this.workspace.root,
      analysis,
      input.position,
    );
    if (code) {
      if (!code.exists) return undefined;
      return {
        documentVersion: documentVersion ?? null,
        workspaceVersion: this.workspace.version,
        target: {
          path: code.path,
          line: code.line,
          startCharacter: 0,
          endCharacter: 0,
          originLine: code.range.start.line + 1,
          originStartCharacter: code.range.start.character,
          originEndCharacter: code.range.end.character,
        },
      };
    }
    const checked = await this.checkedRepository("lookup");
    const target = await resolveWorkflowDefinitionFromAnalysis(
      this.workspace.root,
      analysis,
      input.position,
      checked,
      this.analyses,
      (path) => this.overlays.get(path)?.version,
    );
    return target
      ? {
          documentVersion: documentVersion ?? null,
          workspaceVersion: this.workspace.version,
          target,
        }
      : undefined;
  }

  async hover(
    input: SpecdEditorHoverInput,
  ): Promise<SpecdEditorHover | undefined> {
    const { analysis, documentVersion } = this.analysis(
      input.path,
      input.version,
    );
    const code = await codeLinkAt(
      this.workspace.root,
      analysis,
      input.position,
    );
    if (code)
      return {
        documentVersion: documentVersion ?? null,
        workspaceVersion: this.workspace.version,
        range: code.range,
        contents: code.exists
          ? `\`${code.path}:${code.line}\``
          : code.planned
            ? `\`${code.path}\`: a file not yet written`
            : `\`${code.path}\`: no such file`,
        markdown: true,
      };
    const target = analysis.hoverAt(input.position);
    if (target) {
      if (target.kind === "reference") {
        const checked = await this.checkedRepository("lookup");
        const resolved = await resolveWorkflowHoverFromAnalysis(
          this.workspace.root,
          analysis,
          input.position,
          checked,
          this.analyses,
          (path) => this.overlays.get(path)?.version,
        );
        if (!resolved) return undefined;
        return {
          documentVersion: documentVersion ?? null,
          workspaceVersion: this.workspace.version,
          range: target.range,
          contents: formatDefinitionHover(
            resolved.definition.path,
            resolved.definition.line,
            resolved.content,
          ),
          markdown: true,
        };
      }
      return {
        documentVersion: documentVersion ?? null,
        workspaceVersion: this.workspace.version,
        range: target.range,
        contents: target.kind === "enum" ? target.documentation : target.value,
        markdown: target.kind === "enum",
      };
    }
    const status = openEndedStatusHoverFieldAt(analysis, input.position);
    if (!status) return undefined;
    return {
      documentVersion: documentVersion ?? null,
      workspaceVersion: this.workspace.version,
      range: status.range,
      contents: formatOpenEndedStatusHover(status.artifact, status.value),
      markdown: true,
    };
  }

  format(input: SpecdEditorFormatInput): SpecdEditorFormatResult {
    const { analysis, documentVersion } = this.analysis(
      input.path,
      input.version,
    );
    return {
      documentVersion: documentVersion ?? null,
      text: formatArtifact(analysis.source, input.path, input.tabSize),
    };
  }

  private update(
    input: SpecdEditorDocumentInput,
    operation: "opened" | "changed",
  ): void {
    if (
      !isEditorPath(input.path) ||
      !Number.isSafeInteger(input.version) ||
      input.version < 0 ||
      typeof input.text !== "string"
    ) {
      throw new SpecdRpcError(-32602, "Invalid editor document notification.");
    }
    const current = this.overlays.get(input.path);
    if (operation === "changed" && !current)
      throw new SpecdRpcError(
        -32602,
        "Cannot change an editor document before opening it.",
      );
    if (current && input.version < current.version) return;
    if (current && input.version === current.version) {
      if (current.text === input.text) return;
      throw new SpecdRpcError(
        -32602,
        "Editor document version cannot change its text.",
      );
    }
    this.overlays.set(input.path, { version: input.version, text: input.text });
    this.overlayRevision += 1;
    this.checkedCaches.clear();
  }

  private analysis(
    path: string,
    version?: number,
  ): {
    readonly analysis: DocumentAnalysis;
    readonly documentVersion?: number;
  } {
    if (!isEditorPath(path))
      throw new SpecdRpcError(-32602, "Invalid editor artifact path.");
    const overlay = this.overlays.get(path);
    if (version !== undefined && (!overlay || overlay.version !== version))
      throw new SpecdRpcError(
        -32003,
        "Editor request refers to a stale document version.",
      );
    const source =
      overlay?.text ??
      readCheckedRepositorySnapshot(
        this.workspace.getCheckedRepositorySnapshot(),
      )?.sourceSnapshot.contents.get(path);
    if (source === undefined)
      throw new SpecdRpcError(-32004, "Editor document was not found.");
    const analysis = this.analyses.analyze({
      uri: this.uri(path),
      path,
      version: overlay?.version,
      source,
    });
    return {
      analysis,
      ...(overlay ? { documentVersion: overlay.version } : {}),
    };
  }

  /**
   * Read barrier: every editor read first reconciles the disk, so a save whose watcher event has
   * not been delivered yet is still seen. The reconcile is a stat pass; unchanged files are not read.
   */
  private checkedRepository(
    kind: CheckKind,
  ): Promise<CheckedRepositorySnapshot> {
    return this.refreshCheckedRepository(kind);
  }

  private async refreshCheckedRepository(
    kind: CheckKind,
  ): Promise<CheckedRepositorySnapshot> {
    await this.workspace.reconcileFromDisk();
    const workspaceVersion = this.workspace.version;
    const cached = this.checkedCaches.get(kind);
    if (
      cached &&
      cached.workspaceVersion === workspaceVersion &&
      cached.overlayRevision === this.overlayRevision
    )
      return cached.checked;

    const checked =
      kind === "lookup"
        ? this.workspace.checkWithOverlays(this.overlayTexts())
        : this.fullProposedCheck();
    this.checkedCaches.set(kind, {
      workspaceVersion,
      overlayRevision: this.overlayRevision,
      checked,
    });
    return checked;
  }

  private overlayTexts(): ReadonlyMap<string, string> {
    return new Map(
      [...this.overlays].map(([path, document]) => [path, document.text]),
    );
  }

  /** Whole-repository proposed check: the only path whose diagnostics include link checks. */
  private async fullProposedCheck(): Promise<CheckedRepositorySnapshot> {
    const data = readCheckedRepositorySnapshot(
      this.workspace.getCheckedRepositorySnapshot(),
    );
    if (!data)
      throw new SpecdRpcError(
        -32603,
        "specd checked repository data is unavailable.",
      );
    const overlays = [...this.overlays];
    const root = this.workspace.root;
    let sourceSnapshot: RepositorySourceSnapshot = data.sourceSnapshot;
    for (const [path, document] of overlays) {
      // Keep the repository candidate inventory disk-backed. Open buffers replace
      // captured sources but do not silently add files that have not been saved.
      if (!data.sourceSnapshot.contents.has(path)) continue;
      sourceSnapshot = await overlayRepositorySourceSnapshot(
        root,
        sourceSnapshot,
        path,
        document.text,
      );
    }
    return checkProposedRepositoryWithSourceSnapshot(
      root,
      sourceSnapshot,
      this.workspace.getCheckedRepositorySnapshot(),
    );
  }

  private uri(path: string): string {
    return pathToFileURL(resolve(this.workspace.root, path)).toString();
  }
}
