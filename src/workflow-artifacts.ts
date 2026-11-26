import { isPrunedDirectory } from "./repository-path-policy.js";
import { TaskStatusSchema } from "./workflow-schema.js";
import {
  parseLayout,
  type ParsedLayout,
  type SourceLine,
  type SourceSpan,
} from "./parser.js";
import {
  resolveIndentationWidth,
  type FormattingOptions,
  type IndentationWidth,
} from "./formatting-options.js";
import { expandReferenceArraySyntax } from "./spec-references.js";
import { atomicTagRanges, splitsAtomicRange } from "./record-tags.js";
import { decodeWorkflowModelProjection } from "./workflow-schema.js";
import { RECORDS_DIR, escapeRegExp } from "./records-dir.js";
import type {
  EpicLogModel,
  EpicModel,
  EpicNote,
  PhaseTasksModel,
  PlanModel,
  PlanObject,
  TaskComment,
  TaskModel,
  WorkflowItemBlocker,
  WorkflowPlanReference,
  WorkflowReference,
  WorkflowTaskReference,
  WorkflowSchemaDecodeObserver,
} from "./workflow-schema.js";

export {
  decodeWorkflowModelProjection,
  EpicLogModelSchema,
  EpicModelSchema,
  EpicNoteSchema,
  PhaseTasksModelSchema,
  PlanModelSchema,
  PlanObjectSchema,
  TaskCommentSchema,
  TaskModelSchema,
  WorkflowPlanReferenceSchema,
  WorkflowReferenceSchema,
  WorkflowTaskReferenceSchema,
} from "./workflow-schema.js";
export type {
  EpicLogModel,
  EpicModel,
  EpicNote,
  PhaseTasksModel,
  PlanModel,
  PlanObject,
  TaskComment,
  TaskModel,
  WorkflowModelProjectionResult,
  WorkflowPlanReference,
  WorkflowReference,
  WorkflowTaskReference,
  WorkflowSchemaDecodeObserver,
} from "./workflow-schema.js";

export interface WorkflowArtifactDiagnostic {
  readonly code: string;
  readonly severity: "error";
  readonly filePath: string;
  readonly line: number;
  readonly message: string;
  readonly start?: number;
  readonly end?: number;
}

export interface WorkflowArtifactResult<T> {
  readonly model: T;
  readonly diagnostics: readonly WorkflowArtifactDiagnostic[];
}

export interface WorkflowArtifactCodecObserver {
  readonly onLayoutParse?: WorkflowSchemaDecodeObserver;
  readonly onSchemaDecode?: WorkflowSchemaDecodeObserver;
  readonly onFormat?: WorkflowSchemaDecodeObserver;
}

export interface WorkflowArtifactAnalysis<T> {
  readonly layout: ParsedLayout;
  readonly model: T;
  readonly diagnostics: readonly WorkflowArtifactDiagnostic[];
  readonly formatted: string | undefined;
  readonly sourceFields?: readonly WorkflowArtifactSourceField[];
}

/** Codec-owned source location captured while projecting a semantic artifact field. */
export interface WorkflowArtifactSourceField {
  readonly owner: "plan" | "epic" | "phase" | "task";
  readonly ownerId: string;
  readonly name: string;
  readonly line: number;
  /** The full field, including an indented block when the field has one. */
  readonly span: SourceSpan;
  readonly valueSpan?: SourceSpan;
}

type PlanSection =
  | "outcomes"
  | "decisions"
  | "constraints"
  | "questions"
  | "verification";

const planObjectId = /^(O|D|C|Q|V)\d+$/;

function diagnostic(
  diagnostics: WorkflowArtifactDiagnostic[],
  filePath: string,
  code: string,
  line: number,
  message: string,
): void {
  diagnostics.push({ code, severity: "error", filePath, line, message });
}

function lineContent(line: { readonly content: string }): string {
  return line.content.trimEnd();
}

function isAtArtifactPrintWidth(
  line: Pick<SourceLine, "indentation" | "content">,
): boolean {
  return line.indentation.length + line.content.length === artifactPrintWidth;
}

function isTokenSplitContinuation(
  line: Pick<SourceLine, "indentation" | "content">,
  next: Pick<SourceLine, "indentation" | "content"> | undefined,
  continuationIndentation: number,
): boolean {
  if (
    !next ||
    isBlank(next) ||
    next.indentation.length !== continuationIndentation ||
    /\s$/u.test(line.content)
  )
    return false;
  if (isAtArtifactPrintWidth(line)) return true;

  // UTF-16 columns can leave one unused column when the next code point is
  // supplementary. The distinct continuation indentation remains the cue.
  if (line.indentation.length + line.content.length !== artifactPrintWidth - 1)
    return false;
  const finalCodePoint = Array.from(line.content).at(-1);
  const firstCodePoint = Array.from(next.content)[0];
  return (
    finalCodePoint?.length === 2 &&
    firstCodePoint?.length === 2 &&
    !/\s/u.test(finalCodePoint) &&
    !/\s/u.test(firstCodePoint)
  );
}

function isLegacyWrapMarker(
  line: Pick<SourceLine, "indentation" | "content">,
  next: Pick<SourceLine, "indentation" | "content"> | undefined,
): boolean {
  if (!line.content.endsWith("\\")) return false;
  const marker = /^(.*[\t ])(\\+)$/.exec(line.content);
  if (
    !marker ||
    marker[2]!.length % 2 !== 1 ||
    line.indentation.length + line.content.length < 90 ||
    !next ||
    isBlank(next) ||
    next.indentation.length < line.indentation.length
  )
    return false;
  return true;
}

function hasLegacyWrapMarkers(lines: readonly SourceLine[]): boolean {
  return lines.some((line, index) =>
    isLegacyWrapMarker(line, lines[index + 1]),
  );
}

function decodeLegacyWrapLine(
  content: string,
  line: Pick<SourceLine, "indentation" | "content">,
  next: Pick<SourceLine, "indentation" | "content"> | undefined,
  legacyMode: boolean,
): { readonly text: string; readonly softWrap: boolean } {
  if (!legacyMode) return { text: content, softWrap: false };
  const suffix = /(\\+)$/.exec(content)?.[1];
  if (!suffix) return { text: content, softWrap: false };

  const marked = isLegacyWrapMarker(line, next);
  if (suffix.length % 2 === 1 && !marked)
    return { text: content, softWrap: false };
  const literalCount = marked ? (suffix.length - 1) / 2 : suffix.length / 2;
  return {
    text: `${content.slice(0, -suffix.length)}${"\\".repeat(literalCount)}`,
    softWrap: marked,
  };
}

function isBlank(line: { readonly content: string }): boolean {
  return line.content.trim().length === 0;
}

function indentationStep(
  parent: SourceLine,
  child: SourceLine,
): IndentationWidth | undefined {
  const step = child.indentation.length - parent.indentation.length;
  return step === 2 || step === 4 ? step : undefined;
}

function followingIndentedLine(
  layout: ParsedLayout,
  parentIndex: number,
): SourceLine | undefined {
  const parent = layout.lines[parentIndex]!;
  for (let index = parentIndex + 1; index < layout.lines.length; index += 1) {
    const line = layout.lines[index]!;
    if (isBlank(line)) continue;
    return line.indentation.length > parent.indentation.length
      ? line
      : undefined;
  }
  return undefined;
}

export function planSourceIndentationWidth(
  layout: ParsedLayout,
): IndentationWidth {
  const sections = new Set([
    "outcomes",
    "decisions",
    "constraints",
    "questions",
    "verification",
  ]);
  for (let index = 0; index < layout.lines.length; index += 1) {
    const line = layout.lines[index]!;
    if (!sections.has(line.content.trim())) continue;
    const candidate = followingIndentedLine(layout, index);
    if (candidate && /^(?:O|D|C|Q|V)\d+\s/.test(candidate.content.trim())) {
      const step = indentationStep(line, candidate);
      if (step) return step;
    }
  }
  for (let index = 0; index < layout.lines.length; index += 1) {
    const line = layout.lines[index]!;
    if (!/^goal(?:\s|$)/.test(line.content.trim())) continue;
    const candidate = followingIndentedLine(layout, index);
    const step = candidate && indentationStep(line, candidate);
    if (step) return step;
  }
  return 4;
}

function epicSourceIndentationWidth(layout: ParsedLayout): IndentationWidth {
  for (let index = 0; index < layout.lines.length; index += 1) {
    const line = layout.lines[index]!;
    if (!/^description(?:\s|$)/.test(line.content.trim())) continue;
    const candidate = followingIndentedLine(layout, index);
    const step = candidate && indentationStep(line, candidate);
    if (step) return step;
  }
  return 4;
}

function phaseSourceIndentationWidth(layout: ParsedLayout): IndentationWidth {
  for (let index = 0; index < layout.lines.length; index += 1) {
    const line = layout.lines[index]!;
    if (!/^tasks(?:\s|$)/.test(line.content.trim())) continue;
    const candidate = followingIndentedLine(layout, index);
    if (candidate && taskIdPattern.test(candidate.content.trim())) {
      const step = indentationStep(line, candidate);
      if (step) return step;
    }
  }
  return 4;
}

interface BlockTextResult {
  readonly text: string;
  readonly next: number;
  readonly lineNumbers: readonly number[];
  readonly logicalLines: readonly {
    readonly lineNumber: number;
    readonly continuationLineNumbers: readonly number[];
    readonly text: string;
    readonly hangingIndentation: number;
    readonly verbatim: boolean;
  }[];
}

const proseListMarker = /^(?:[-*+]|\d{1,9}[.)])( {1,4})(?=\S)/;
const proseFenceMarker = /^(`{3,}|~{3,})(.*)$/;
const proseBlockStart =
  /^(?:(?:[-*+]|\d{1,9}[.)])(?:\s|$)|#{1,6}(?:\s|$)|>|\||`{3,}|~{3,})/;

function proseHangingWidth(text: string): number {
  return proseListMarker.exec(text)?.[0].length ?? 0;
}

function isVerbatimProseLine(text: string): boolean {
  return /^(?:\||#{1,6}(?:\s|$))/.test(text);
}

function endsWithSpaceHardBreak(text: string): boolean {
  return / {2,}$/.test(text);
}

function endsWithHardBreak(text: string): boolean {
  return endsWithSpaceHardBreak(text) || /(?:^|[^\\])(?:\\\\)*\\$/.test(text);
}

function advanceProseFence(
  fence: string | undefined,
  text: string,
): { readonly fence: string | undefined; readonly inside: boolean } {
  const marker = proseFenceMarker.exec(text);
  if (fence !== undefined) {
    const closes =
      marker !== null && marker[1]!.startsWith(fence) && !marker[2]!.trim();
    return { fence: closes ? undefined : fence, inside: true };
  }
  return marker
    ? { fence: marker[1]!, inside: true }
    : { fence: undefined, inside: false };
}

/**
 * Block text as the codec reads it back once written: inside prose a newline is a
 * space, unless a blank line, a block start (list item, heading, table row, quote,
 * fence), a fenced line, a different indentation or a trailing `\` line break
 * separates the lines.
 */
export function foldProseNewlines(text: string): string {
  const out: string[] = [];
  let fence: string | undefined;
  let previous:
    | {
        readonly indent: number;
        readonly hanging: number;
        readonly open: boolean;
      }
    | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) {
      out.push(line);
      previous = undefined;
      continue;
    }
    const indent = /^ */.exec(line)![0].length;
    const body = line.slice(indent);
    const state = advanceProseFence(fence, body);
    fence = state.fence;
    const verbatim = state.inside || isVerbatimProseLine(body);
    const joins =
      previous?.open === true &&
      !verbatim &&
      !proseBlockStart.test(body) &&
      (indent === previous.indent || indent === previous.hanging);
    if (joins) out[out.length - 1] = `${out.at(-1)!.trimEnd()} ${body}`;
    else out.push(line);
    previous = {
      indent: joins ? previous!.indent : indent,
      hanging: joins ? previous!.hanging : indent + proseHangingWidth(body),
      open: !verbatim && !endsWithHardBreak(body),
    };
  }
  return out.join("\n");
}

function blockText(
  lines: readonly SourceLine[],
  start: number,
  minimumIndent: number,
  legacyWrapMode: boolean,
): BlockTextResult {
  const collected: (
    | {
        readonly lineNumber: number;
        readonly continuationLineNumbers: readonly number[];
        readonly text: string;
        readonly indentation: number;
        readonly hangingColumn: number;
        readonly verbatim: boolean;
      }
    | undefined
  )[] = [];
  const lineNumbers: number[] = [];
  let index = start;
  let pendingText: string | undefined;
  let pendingAlignedWrap = false;
  let pendingJoinSpace = false;
  let pendingLineNumber: number | undefined;
  let pendingContinuationLineNumbers: number[] = [];
  let pendingIndentation = minimumIndent;
  let pendingHangingColumn = minimumIndent;
  let pendingVerbatim = false;
  let fence: string | undefined;
  let tokenContinuationIndentation: number | undefined;
  const flushPending = () => {
    if (pendingText !== undefined)
      collected.push({
        lineNumber: pendingLineNumber!,
        continuationLineNumbers: pendingContinuationLineNumbers,
        text: pendingText,
        indentation: pendingIndentation,
        hangingColumn: pendingHangingColumn,
        verbatim: pendingVerbatim,
      });
    pendingText = undefined;
    pendingAlignedWrap = false;
    pendingLineNumber = undefined;
    pendingContinuationLineNumbers = [];
    pendingVerbatim = false;
    tokenContinuationIndentation = undefined;
  };
  const startPending = (line: SourceLine, text: string) => {
    const fenceState = advanceProseFence(fence, text);
    fence = fenceState.fence;
    pendingVerbatim = fenceState.inside || isVerbatimProseLine(text);
    pendingText = text;
    pendingLineNumber = line.number;
    pendingIndentation = line.indentation.length;
    pendingHangingColumn =
      line.indentation.length + (pendingVerbatim ? 0 : proseHangingWidth(text));
  };

  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      let nextContent = index + 1;
      while (nextContent < lines.length && isBlank(lines[nextContent]!))
        nextContent += 1;
      if (
        nextContent >= lines.length ||
        lines[nextContent]!.indentation.length < minimumIndent
      )
        break;
      flushPending();
      collected.push(undefined);
      index += 1;
      continue;
    }
    if (line.indentation.length < minimumIndent) break;
    const decoded = decodeLegacyWrapLine(
      line.content,
      line,
      lines[index + 1],
      legacyWrapMode,
    );
    const decodedText = decoded.text;
    const previousLine = lines[index - 1];
    const continuingToken =
      tokenContinuationIndentation !== undefined &&
      line.indentation.length === tokenContinuationIndentation &&
      previousLine !== undefined &&
      isAtArtifactPrintWidth(previousLine);
    let firstPhysicalLine = true;
    if (pendingText === undefined) {
      startPending(line, decodedText);
    } else if (pendingAlignedWrap || continuingToken) {
      pendingText = pendingJoinSpace
        ? `${pendingText.trimEnd()} ${decodedText.trimStart()}`
        : pendingText + decodedText;
      pendingContinuationLineNumbers.push(line.number);
      firstPhysicalLine = false;
    } else {
      flushPending();
      startPending(line, decodedText);
    }
    const nextLine = lines[index + 1];
    const wrapColumn = firstPhysicalLine
      ? pendingHangingColumn
      : line.indentation.length;
    const startsTokenContinuation =
      !pendingVerbatim &&
      nextLine !== undefined &&
      isTokenSplitContinuation(line, nextLine, wrapColumn + 1);
    const continuesTokenContinuation =
      !pendingVerbatim &&
      continuingToken &&
      isAtArtifactPrintWidth(line) &&
      nextLine?.indentation.length === tokenContinuationIndentation;
    // A newline inside prose is a space: the next line continues this one when it is
    // aligned with it and does not start a block. A trailing `\` is the visible line
    // break; two trailing spaces, the old one, read as that marker once.
    const alignedNext =
      !pendingVerbatim &&
      nextLine !== undefined &&
      !isBlank(nextLine) &&
      !proseBlockStart.test(nextLine.content) &&
      (nextLine.indentation.length === line.indentation.length ||
        nextLine.indentation.length === wrapColumn);
    const hardBreak = alignedNext && endsWithHardBreak(decodedText);
    const softWrapsToNext = alignedNext && !hardBreak;
    const tokenOrMarked =
      decoded.softWrap || startsTokenContinuation || continuesTokenContinuation;
    pendingAlignedWrap = tokenOrMarked || softWrapsToNext;
    pendingJoinSpace = softWrapsToNext && !tokenOrMarked;
    if (!pendingVerbatim && !tokenOrMarked) {
      if (hardBreak && / {2,}$/.test(pendingText!))
        pendingText = pendingText!.replace(/ {2,}$/, "\\");
      else if (!hardBreak) pendingText = pendingText!.trimEnd();
    }
    tokenContinuationIndentation = startsTokenContinuation
      ? nextLine!.indentation.length
      : continuesTokenContinuation
        ? tokenContinuationIndentation
        : undefined;
    lineNumbers.push(line.number);
    index += 1;
  }
  flushPending();
  const base = Math.min(
    ...collected.flatMap((entry) => (entry ? [entry.indentation] : [])),
  );
  const logicalLines = collected.flatMap((entry) =>
    entry
      ? [
          {
            lineNumber: entry.lineNumber,
            continuationLineNumbers: entry.continuationLineNumbers,
            text: `${" ".repeat(entry.indentation - base)}${entry.text}`,
            hangingIndentation: entry.hangingColumn - base,
            verbatim: entry.verbatim,
          },
        ]
      : [],
  );
  let logicalIndex = 0;
  return {
    text: collected
      .map((entry) => (entry ? logicalLines[logicalIndex++]!.text : ""))
      .join("\n"),
    next: index,
    lineNumbers,
    logicalLines,
  };
}

function foldInlineContinuations(
  lines: readonly SourceLine[],
  start: number,
  indentation: number,
  value: string,
  legacyWrapMode: boolean,
  stopAtArrayClose = false,
): { readonly value: string; readonly next: number } {
  const firstLine = lines[start - 1];
  const decodedInitial = firstLine
    ? decodeLegacyWrapLine(value, firstLine, lines[start], legacyWrapMode)
    : { text: value, softWrap: false };
  let tokenContinuationIndentation =
    firstLine !== undefined &&
    isTokenSplitContinuation(firstLine, lines[start], indentation + 1)
      ? indentation + 1
      : undefined;
  let separatorOverflowContinuation = false;
  const isSeparatorOverflowBlank = (index: number) => {
    const line = lines[index];
    const previous = lines[index - 1];
    return (
      line !== undefined &&
      isBlank(line) &&
      line.indentation.length === artifactPrintWidth &&
      (separatorOverflowContinuation ||
        (previous !== undefined &&
          isAtArtifactPrintWidth(previous) &&
          /\s$/.test(previous.content)))
    );
  };
  const hasContinuation = (index: number) => {
    const line = lines[index];
    if (!line) return false;
    if (isSeparatorOverflowBlank(index)) return true;
    if (
      isBlank(line) &&
      separatorOverflowContinuation &&
      line.indentation.length >= indentation
    )
      return true;
    if (isBlank(line)) return false;
    if (separatorOverflowContinuation && line.indentation.length >= indentation)
      return true;
    if (line.indentation.length === indentation) return true;
    const previous = lines[index - 1];
    return (
      previous !== undefined &&
      ((tokenContinuationIndentation !== undefined &&
        line.indentation.length === tokenContinuationIndentation &&
        (isTokenSplitContinuation(previous, line, indentation + 1) ||
          (previous.indentation.length === tokenContinuationIndentation &&
            (isAtArtifactPrintWidth(previous) ||
              /\s$/.test(previous.content))))) ||
        (/\s$/.test(previous.content) && line.indentation.length > indentation))
    );
  };
  let folded = decodedInitial.text;
  let previousLegacySoftWrap = decodedInitial.softWrap;
  let next = start;

  while (hasContinuation(next)) {
    const line = lines[next]!;
    const previousLine = lines[next - 1]!;
    if (isBlank(line)) {
      const extraWhitespace = " ".repeat(
        Math.max(0, line.indentation.length - indentation),
      );
      if (!separatorOverflowContinuation) {
        const separator = /\s+$/.exec(previousLine.content)?.[0] ?? "";
        folded += `${separator}${extraWhitespace}`;
      } else {
        folded += extraWhitespace;
      }
      separatorOverflowContinuation = true;
      next += 1;
      continue;
    }
    if (separatorOverflowContinuation) {
      folded += `${" ".repeat(
        Math.max(0, line.indentation.length - indentation),
      )}${line.content}`;
      separatorOverflowContinuation = false;
      next += 1;
      continue;
    }
    const decodedLine = decodeLegacyWrapLine(
      line.content,
      line,
      lines[next + 1],
      legacyWrapMode,
    );
    const hardContinuation =
      tokenContinuationIndentation !== undefined &&
      line.indentation.length === tokenContinuationIndentation &&
      isTokenSplitContinuation(
        previousLine,
        line,
        tokenContinuationIndentation,
      );
    const structuralContinuation =
      tokenContinuationIndentation !== undefined &&
      line.indentation.length === tokenContinuationIndentation;
    const separator = /\s+$/.exec(previousLine.content)?.[0] ?? "";
    const continuationContent = hardContinuation
      ? decodedLine.text
      : `${" ".repeat(
          structuralContinuation
            ? 0
            : Math.max(0, line.indentation.length - indentation),
        )}${decodedLine.text}`;
    folded +=
      stopAtArrayClose || hardContinuation || previousLegacySoftWrap
        ? decodedLine.text
        : separator
          ? `${next === start ? separator : ""}${continuationContent}`
          : `\n${continuationContent.trim()}`;
    previousLegacySoftWrap = decodedLine.softWrap;
    const nextLine = lines[next + 1];
    if (nextLine && isTokenSplitContinuation(line, nextLine, indentation + 1)) {
      tokenContinuationIndentation = indentation + 1;
    } else if (
      tokenContinuationIndentation !== undefined &&
      line.indentation.length === tokenContinuationIndentation &&
      isAtArtifactPrintWidth(line) &&
      nextLine?.indentation.length === tokenContinuationIndentation
    ) {
      // Continue the same exact-width token run at its distinct indentation.
    } else if (
      tokenContinuationIndentation !== undefined &&
      line.indentation.length === tokenContinuationIndentation &&
      /\s$/.test(line.content) &&
      nextLine?.indentation.length === tokenContinuationIndentation
    ) {
      // A separator can also continue a token-split line into the next word.
    } else {
      tokenContinuationIndentation = undefined;
    }
    next += 1;
    if (stopAtArrayClose && line.content.includes("]")) break;
  }

  return { value: folded, next };
}

interface FormatRole {
  readonly indentation: number;
  readonly content: string;
  readonly continuationIndentation?: number;
  readonly wrapAsValue?: boolean;
  readonly softWrapInline?: boolean;
  readonly softWrapToken?: boolean;
  readonly prose?: {
    readonly verbatim: boolean;
    readonly hardBreak: boolean;
  };
}

interface OrderedFieldRange {
  readonly name: string;
  readonly startLine: number;
  readonly endLineExclusive: number;
}

interface OrderedFieldGroup {
  readonly headingLine: number;
  readonly endLineExclusive: number;
  readonly fields: readonly OrderedFieldRange[];
}

interface InternalPlanResult {
  readonly result: WorkflowArtifactResult<PlanModel>;
  readonly formatRoles: ReadonlyMap<number, FormatRole>;
  readonly layout: ParsedLayout;
  readonly sourceFields: readonly WorkflowArtifactSourceField[];
  readonly suppressedLines?: ReadonlySet<number>;
}

function workflowFieldValueSpan(
  line: SourceLine,
  fieldName: string,
  value: string,
  lastLine?: SourceLine,
): SourceSpan {
  const nameOffset = line.content.indexOf(fieldName);
  const afterName = nameOffset + fieldName.length;
  const separatorLength =
    /^[\t ]+/.exec(line.content.slice(afterName))?.[0].length ?? 0;
  const start = line.contentSpan.start + afterName + separatorLength;
  return {
    start,
    end: lastLine ? lastLine.contentSpan.end : start + value.length,
  };
}

/** Return a Plan filename ID only for canonical, discoverable repository paths. */
export function planIdFromRepositoryPath(filePath: string): string | undefined {
  if (
    filePath.includes("\\") ||
    filePath.includes("\0") ||
    !filePath.startsWith(`${RECORDS_DIR}/plans/`)
  )
    return undefined;
  const segments = filePath.split("/");
  if (
    segments.some(
      (segment) => !segment || segment === "." || segment === "..",
    ) ||
    isPrunedDirectory(filePath)
  )
    return undefined;
  return /^([A-Za-z][A-Za-z0-9_-]*)\.plan$/.exec(segments.at(-1)!)?.[1];
}

function parsePlanInternal(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
  indentationWidth: IndentationWidth = 4,
): InternalPlanResult {
  observer?.onLayoutParse?.("plan");
  const layout = parseLayout(source);
  const sourceWidth = planSourceIndentationWidth(layout);
  const diagnostics: WorkflowArtifactDiagnostic[] = layout.syntaxIssues.map(
    (issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      severity: "error",
      filePath,
      line: issue.line,
      message: issue.message,
    }),
  );
  const lines = layout.lines;
  const legacyWrapMode = hasLegacyWrapMarkers(lines);
  const formatRoles = new Map<number, FormatRole>();
  const sourceFields: WorkflowArtifactSourceField[] = [];
  const suppressedLines = new Set<number>();
  const pathId = planIdFromRepositoryPath(filePath);
  if (!pathId) {
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_PATH",
      1,
      `Expected a canonical repository path under ${RECORDS_DIR}/plans/ ending in <plan-id>.plan.`,
    );
  }

  const firstIndex = lines.findIndex((line) => !isBlank(line));
  const headerLine = firstIndex >= 0 ? lines[firstIndex]! : undefined;
  const header = headerLine
    ? /^plan\s+([A-Za-z][A-Za-z0-9_-]*)$/.exec(headerLine.content.trim())
    : undefined;
  if (!header || !headerLine) {
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_HEADER",
      headerLine?.number ?? 1,
      "Expected `plan <id>` as the first non-blank line.",
    );
  }
  const id = header?.[1] ?? pathId ?? "";
  if (headerLine && header)
    formatRoles.set(headerLine.number, {
      indentation: 0,
      content: `plan ${id}`,
    });
  if (pathId && header && pathId !== id) {
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_ID_PATH_MISMATCH",
      headerLine!.number,
      `Plan ID ${id} does not match filename ID ${pathId}.`,
    );
  }

  let title = "";
  let status: string | undefined;
  let goal = "";
  const collections: Record<PlanSection, PlanObject[]> = {
    outcomes: [],
    decisions: [],
    constraints: [],
    questions: [],
    verification: [],
  };
  const sectionLines = new Map<PlanSection, number>();
  const seenFields = new Map<string, number>();
  const seenObjectIds = new Map<string, number>();
  let index = headerLine ? firstIndex + 1 : 0;

  const fields = new Set(["title", "status", "superseded_by", "goal"]);
  let supersededBy: { value: string; line: number } | undefined;
  const sections = new Set<PlanSection>([
    "outcomes",
    "decisions",
    "constraints",
    "questions",
    "verification",
  ]);
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const content = line.content.trim();
    const fieldMatch = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/.exec(content);
    const name = fieldMatch?.[1];
    if (!name) {
      diagnostic(
        diagnostics,
        filePath,
        "PLAN_ENTRY",
        line.number,
        `Unrecognized plan line: ${content}.`,
      );
      index += 1;
      continue;
    }
    if (fields.has(name)) {
      const previous = seenFields.get(name);
      if (previous !== undefined)
        diagnostic(
          diagnostics,
          filePath,
          "DUPLICATE_PLAN_FIELD",
          line.number,
          `Field ${name} appears more than once.`,
        );
      else seenFields.set(name, line.number);
      let value = fieldMatch?.[2] ?? "";
      let consumedNext = index + 1;
      if (value && (name === "title" || name === "status")) {
        const folded = foldInlineContinuations(
          lines,
          consumedNext,
          sourceValueIndentation(line, name),
          value,
          legacyWrapMode,
        );
        value = folded.value;
        while (consumedNext < folded.next)
          suppressedLines.add(lines[consumedNext++]!.number);
      }
      if (name === "title") {
        title = value;
        if (previous === undefined)
          sourceFields.push({
            owner: "plan",
            ownerId: id,
            name: "title",
            line: line.number,
            span: line.span,
            valueSpan: workflowFieldValueSpan(
              line,
              name,
              fieldMatch?.[2] ?? "",
            ),
          });
        formatRoles.set(line.number, {
          indentation: 0,
          content: `title   ${value}`.trimEnd(),
        });
        if (!value)
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_TITLE",
            line.number,
            "Plan title must not be empty.",
          );
        index = consumedNext;
      } else if (name === "status") {
        status = value;
        if (previous === undefined)
          sourceFields.push({
            owner: "plan",
            ownerId: id,
            name: "status",
            line: line.number,
            span: line.span,
            valueSpan: workflowFieldValueSpan(
              line,
              name,
              fieldMatch?.[2] ?? "",
            ),
          });
        formatRoles.set(line.number, {
          indentation: 0,
          content: `status  ${value}`.trimEnd(),
        });
        if (!value)
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_STATUS",
            line.number,
            "Plan status must not be empty.",
          );
        index = consumedNext;
      } else if (name === "superseded_by") {
        supersededBy = { value, line: line.number };
        formatRoles.set(line.number, {
          indentation: 0,
          content: `superseded_by  ${value}`.trimEnd(),
        });
        if (!/^@\S+$/.test(value))
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_SUPERSEDED_BY",
            line.number,
            "superseded_by names one record: @<kind>.<name>.",
          );
        index = consumedNext;
      } else {
        formatRoles.set(line.number, { indentation: 0, content: "goal" });
        if (value)
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_GOAL_INLINE",
            line.number,
            "The goal field uses an indented text block.",
          );
        const block = blockText(
          lines,
          index + 1,
          line.indentation.length + sourceWidth,
          legacyWrapMode,
        );
        goal = block.text;
        if (previous === undefined) {
          const lastBlockLine = block.lineNumbers.at(-1);
          sourceFields.push({
            owner: "plan",
            ownerId: id,
            name: "goal",
            line: line.number,
            span: {
              start: line.span.start,
              end: lastBlockLine
                ? lines[lastBlockLine - 1]!.span.end
                : line.span.end,
            },
          });
        }
        markBlockRoles(formatRoles, block, indentationWidth, suppressedLines);
        if (!goal)
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_GOAL",
            line.number,
            "Plan goal must contain text.",
          );
        index = block.next;
      }
      continue;
    }
    if (sections.has(name as PlanSection) && !(fieldMatch?.[2] ?? "")) {
      const section = name as PlanSection;
      const sectionStartIndex = index;
      formatRoles.set(line.number, { indentation: 0, content: section });
      const previous = sectionLines.get(section);
      if (previous !== undefined)
        diagnostic(
          diagnostics,
          filePath,
          "DUPLICATE_PLAN_SECTION",
          line.number,
          `Section ${section} appears more than once.`,
        );
      else sectionLines.set(section, line.number);
      index += 1;
      while (index < lines.length) {
        const entry = lines[index]!;
        if (isBlank(entry)) {
          index += 1;
          continue;
        }
        if (entry.indentation.length < line.indentation.length + sourceWidth)
          break;
        const match = /^(O\d+|D\d+|C\d+|Q\d+|V\d+)\s+(.+)$/.exec(
          entry.content.trim(),
        );
        if (!match) {
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_OBJECT",
            entry.number,
            `Expected a plan object heading under ${section}.`,
          );
          index += 1;
          continue;
        }
        const objectId = match[1]!;
        const sourceObjectTitle = match[2]!;
        const titleValueColumn = entry.indentation.length + objectId.length + 2;
        const bodyValueColumn = entry.indentation.length + sourceWidth;
        const ambiguousTitleColumn = titleValueColumn === bodyValueColumn;
        const titleContinuationColumn = ambiguousTitleColumn
          ? bodyValueColumn + 1
          : titleValueColumn;
        const isTitleContinuation = (candidateIndex: number) => {
          const candidate = lines[candidateIndex];
          const previous = lines[candidateIndex - 1];
          return (
            candidate !== undefined &&
            !isBlank(candidate) &&
            (candidate.indentation.length === titleContinuationColumn ||
              isTokenSplitContinuation(
                previous ?? entry,
                candidate,
                titleContinuationColumn + 1,
              ))
          );
        };
        const decodedObjectTitle = decodeLegacyWrapLine(
          sourceObjectTitle,
          entry,
          lines[index + 1],
          legacyWrapMode,
        );
        let objectTitle = decodedObjectTitle.text;
        let previousLegacySoftWrap = decodedObjectTitle.softWrap;
        let consumedTitleLines = index + 1;
        let previousTitleLine = entry;
        while (isTitleContinuation(consumedTitleLines)) {
          const continuation = lines[consumedTitleLines]!;
          const decodedContinuation = decodeLegacyWrapLine(
            continuation.content,
            continuation,
            lines[consumedTitleLines + 1],
            legacyWrapMode,
          );
          const separator = /\s+$/.exec(previousTitleLine.content)?.[0] ?? "";
          const tokenSplit = isTokenSplitContinuation(
            previousTitleLine,
            continuation,
            titleContinuationColumn + 1,
          );
          const separatorForContinuation =
            consumedTitleLines === index + 1 ? separator : "";
          objectTitle += previousLegacySoftWrap
            ? decodedContinuation.text
            : separator
              ? `${separatorForContinuation}${decodedContinuation.text}`
              : tokenSplit
                ? decodedContinuation.text
                : `\n${decodedContinuation.text.trim()}`;
          previousLegacySoftWrap = decodedContinuation.softWrap;
          suppressedLines.add(continuation.number);
          previousTitleLine = continuation;
          consumedTitleLines += 1;
        }
        formatRoles.set(entry.number, {
          indentation: indentationWidth,
          content: `${objectId}  ${objectTitle}`,
          softWrapInline: true,
          continuationIndentation:
            indentationWidth + objectId.length + 2 === indentationWidth * 2
              ? indentationWidth * 2 + 1
              : indentationWidth + objectId.length + 2,
        });
        const objectKind = objectId[0]!;
        const expectedKind = (
          {
            outcomes: "O",
            decisions: "D",
            constraints: "C",
            questions: "Q",
            verification: "V",
          } as const
        )[section];
        if (!planObjectId.test(objectId) || objectKind !== expectedKind) {
          diagnostic(
            diagnostics,
            filePath,
            "PLAN_OBJECT_KIND",
            entry.number,
            `${section} entries must use ${expectedKind} IDs.`,
          );
        }
        const priorObject = seenObjectIds.get(objectId);
        if (priorObject !== undefined)
          diagnostic(
            diagnostics,
            filePath,
            "DUPLICATE_PLAN_OBJECT_ID",
            entry.number,
            `Plan object ID ${objectId} appears more than once.`,
          );
        else seenObjectIds.set(objectId, entry.number);
        const details = blockText(
          lines,
          consumedTitleLines,
          entry.indentation.length + sourceWidth,
          legacyWrapMode,
        );
        markBlockRoles(
          formatRoles,
          details,
          indentationWidth * 2,
          suppressedLines,
        );
        collections[section].push({
          id: objectId,
          title: objectTitle,
          ...(details.text ? { description: details.text } : {}),
          line: entry.number,
        });
        index = details.next;
      }
      if (previous === undefined) {
        const sectionLinesInSource = lines
          .slice(sectionStartIndex, index)
          .filter((sectionLine) => !isBlank(sectionLine));
        const lastSectionLine = sectionLinesInSource.at(-1) ?? line;
        sourceFields.push({
          owner: "plan",
          ownerId: id,
          name: section,
          line: line.number,
          span: { start: line.span.start, end: lastSectionLine.span.end },
        });
      }
      continue;
    }
    diagnostic(
      diagnostics,
      filePath,
      "UNKNOWN_PLAN_FIELD",
      line.number,
      `Unrecognized plan field: ${name}.`,
    );
    index += 1;
  }

  if (!title)
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_TITLE",
      headerLine?.number ?? 1,
      "Plan must have exactly one non-empty title.",
    );
  if (
    seenFields.get("title") === undefined &&
    !diagnostics.some((item) => item.code === "PLAN_TITLE")
  ) {
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_TITLE",
      headerLine?.number ?? 1,
      "Plan must have exactly one non-empty title.",
    );
  }
  if (!seenFields.has("goal"))
    diagnostic(
      diagnostics,
      filePath,
      "PLAN_GOAL",
      headerLine?.number ?? 1,
      "Plan must have exactly one goal field.",
    );

  const projection: unknown = {
    kind: "plan",
    id,
    line: headerLine?.number ?? 1,
    filePath,
    title,
    ...(status !== undefined ? { status } : {}),
    ...(supersededBy !== undefined ? { supersededBy } : {}),
    goal,
    verification: collections.verification,
    outcomes: collections.outcomes,
    decisions: collections.decisions,
    constraints: collections.constraints,
    questions: collections.questions,
  };
  const admitted = decodeWorkflowModelProjection(
    "plan",
    projection,
    filePath,
    observer?.onSchemaDecode,
  );
  diagnostics.push(...admitted.diagnostics);
  const model = admitted.admitted
    ? admitted.model
    : {
        kind: "plan" as const,
        id,
        line: headerLine?.number ?? 1,
        filePath,
        title: "",
        goal: "",
        verification: [],
        outcomes: [],
        decisions: [],
        constraints: [],
        questions: [],
      };
  return {
    result: { model, diagnostics },
    formatRoles,
    layout,
    sourceFields,
    suppressedLines,
  };
}

function formatParsedPlan(parsed: InternalPlanResult): string {
  const lines = parsed.layout.lines.filter(
    (line) => !parsed.suppressedLines?.has(line.number),
  );
  const canonical = lines.map((line) => {
    if (isBlank(line)) return "";
    const role = parsed.formatRoles.get(line.number);
    if (!role) return wrapArtifactLine(lineContent(line), true).join("\n");
    if (role.prose) return formatProseLine(role).join("\n");
    const rendered = `${" ".repeat(role.indentation)}${role.content}`.trimEnd();
    return wrapArtifactLine(
      rendered,
      role.wrapAsValue ?? true,
      role.continuationIndentation ??
        (role.wrapAsValue === false ? role.indentation : undefined),
      role.softWrapInline ?? false,
    ).join("\n");
  });
  const output = canonical.join("\n");
  return `${output}\n`;
}

export function analyzePlanArtifact(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
  options?: FormattingOptions,
): WorkflowArtifactAnalysis<PlanModel> {
  const indentationWidth = resolveIndentationWidth(options);
  const parsed = parsePlanInternal(
    source,
    filePath,
    observer,
    indentationWidth,
  );
  const diagnostics = locateWorkflowDiagnostics(
    parsed.layout,
    parsed.result.diagnostics,
  );
  let formatted: string | undefined;
  let formattingAttempted = false;
  return {
    layout: parsed.layout,
    model: parsed.result.model,
    diagnostics,
    get formatted() {
      if (!formattingAttempted) {
        if (diagnostics.length === 0) {
          observer?.onFormat?.("plan");
          formatted = formatParsedPlan(parsed);
        }
        formattingAttempted = true;
      }
      return formatted;
    },
    sourceFields: parsed.sourceFields,
  };
}

export function parsePlan(
  source: string,
  filePath: string,
): WorkflowArtifactResult<PlanModel> {
  return parsePlanInternal(source, filePath).result;
}

export function validatePlan(
  source: string,
  filePath: string,
): WorkflowArtifactResult<PlanModel> {
  return parsePlan(source, filePath);
}

export class WorkflowArtifactFormatError extends Error {
  constructor(readonly diagnostics: readonly WorkflowArtifactDiagnostic[]) {
    super("Cannot format an invalid workflow artifact.");
    this.name = "WorkflowArtifactFormatError";
  }
}

export function formatPlan(
  source: string,
  filePath: string,
  options?: FormattingOptions,
): string {
  const analysis = analyzePlanArtifact(source, filePath, undefined, options);
  if (analysis.diagnostics.length)
    throw new WorkflowArtifactFormatError(analysis.diagnostics);
  return analysis.formatted!;
}

const taskStatuses = new Set<string>(TaskStatusSchema.literals);
const priorities = new Set<TaskModel["priority"]>([
  "low",
  "medium",
  "high",
  "max",
]);
const identifierPattern = /^[A-Za-z][A-Za-z0-9_-]*$/;
const taskIdPattern = /^T\d+(?:[A-Za-z]\d*)*$/;

function isTaskPriority(value: string): value is TaskModel["priority"] {
  return priorities.has(value as TaskModel["priority"]);
}
/** A phase id: `P` and a number, then optional letter-number segments. */
export const phaseIdPattern = /^P\d+(?:[A-Za-z]\d*)*$/;

/** A qualified Task reference, `@task.EPIC.T1`: groups 1 and 2 are the Epic and Task ids. */
export const taskReferencePattern =
  /^@task\.([A-Za-z][A-Za-z0-9_-]*)\.(T\d+(?:[A-Za-z]\d*)*)$/;

function parseLabelArray(
  value: string,
  line: number,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
): string[] {
  const match = /^\[\s*(.*?)\s*\]$/.exec(value.trim());
  if (!match) {
    diagnostic(
      diagnostics,
      filePath,
      "TASK_LABELS",
      line,
      "labels must use a bracketed array such as [one, two].",
    );
    return [];
  }
  if (!match[1]!.trim()) return [];
  const values = match[1]!.split(",").map((label) => label.trim());
  if (values.some((label) => !label)) {
    diagnostic(
      diagnostics,
      filePath,
      "TASK_LABELS",
      line,
      "labels arrays cannot contain empty entries.",
    );
  }
  for (const label of values.filter(Boolean)) {
    if (!identifierPattern.test(label)) {
      diagnostic(
        diagnostics,
        filePath,
        "TASK_LABEL",
        line,
        "Each label must be an identifier.",
      );
    }
  }
  return values.filter(Boolean);
}

function parseTaskAddress(
  value: string,
  line: number,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
  localEpicId?: string,
): WorkflowTaskReference | undefined {
  const match = taskReferencePattern.exec(value);
  const localMatch = localEpicId
    ? /^@(T\d+(?:[A-Za-z]\d*)*)$/.exec(value)
    : undefined;
  if (localMatch) {
    return {
      kind: "task",
      epicId: localEpicId!,
      taskId: localMatch[1]!,
      value,
      line,
    };
  }
  if (!match) {
    diagnostic(
      diagnostics,
      filePath,
      "INVALID_TASK_REFERENCE",
      line,
      `Invalid task reference ${value}.`,
    );
    return undefined;
  }
  return { kind: "task", epicId: match[1]!, taskId: match[2]!, value, line };
}

function parsePlanAddress(
  value: string,
  line: number,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
  outcomeOnly = false,
): WorkflowPlanReference | undefined {
  const match = /^@plan\.([A-Za-z][A-Za-z0-9_-]*)(?:\.([ODCQV]\d+))?$/.exec(
    value,
  );
  if (!match || (outcomeOnly && !/^O\d+$/.test(match[2] ?? ""))) {
    diagnostic(
      diagnostics,
      filePath,
      "INVALID_PLAN_REFERENCE",
      line,
      match && outcomeOnly
        ? `satisfies accepts only Plan Outcomes, such as @plan.${match[1]}.O1; ${value} is not an Outcome reference. Use derives_from for Decisions, Constraints, Questions, and Verification targets.`
        : `Invalid Plan reference "${value}". Use @plan.<PlanID> or @plan.<PlanID>.<ObjectID>, where ObjectID names an Outcome (O1), Decision (D1), Constraint (C1), Question (Q1), or Verification target (V1).`,
    );
    return undefined;
  }
  return {
    kind: "plan",
    planId: match[1]!,
    ...(match[2] ? { objectId: match[2] } : {}),
    value,
    line,
  };
}

function referenceArray<T extends WorkflowReference>(
  value: string,
  line: number,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
  parse: (item: string) => T | undefined,
): T[] {
  const items = expandReferenceArraySyntax(value);
  if (!items) {
    diagnostic(
      diagnostics,
      filePath,
      "REFERENCE_ARRAY",
      line,
      "Relationship values must use a bracketed reference array or a qualified shared-prefix group.",
    );
    return [];
  }
  const values: T[] = [];
  for (const item of items) {
    if (!item) {
      diagnostic(
        diagnostics,
        filePath,
        "REFERENCE_ARRAY",
        line,
        "Reference arrays cannot contain empty entries.",
      );
      continue;
    }
    const parsed = parse(item);
    if (parsed) values.push(parsed);
  }
  return values;
}

function canonicalReferenceArray(value: string): string {
  const trimmed = value.trim();
  const group =
    /^(@(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*)\.\{([^{}]*)\}$/.exec(
      trimmed,
    );
  if (group) {
    const members = group[2]!.split(",").map((member) => member.trim());
    if (members.every(Boolean)) return `${group[1]}.{${members.join(",")}}`;
  }
  const items = expandReferenceArraySyntax(trimmed);
  if (!items) return trimmed;
  return `[${items.join(", ")}]`;
}

const itemBlockerPattern =
  /^@[A-Za-z][A-Za-z0-9-]*\.[A-Za-z][A-Za-z0-9-]*#[^\s,[\]{}]+$/;

/** Whether a `blocked_by` entry names a Markdown item, `@<kind>.<name>#<slug>`, rather than a Task. */
export function isItemBlockerAddress(value: string): boolean {
  return itemBlockerPattern.test(value);
}

/**
 * Split a Task's `blocked_by` value into Markdown item addresses and the rest, which stay a task
 * reference array. A value that is not an array is left whole for the usual diagnostics.
 */
function splitItemBlockers(value: string): {
  readonly value: string;
  readonly items: readonly string[];
} {
  const items = expandReferenceArraySyntax(value);
  if (!items || !items.some((item) => itemBlockerPattern.test(item)))
    return { value, items: [] };
  const rest = items.filter((item) => !itemBlockerPattern.test(item));
  return {
    value: `[${rest.join(", ")}]`,
    items: items.filter((item) => itemBlockerPattern.test(item)),
  };
}

function typedReferenceArray(
  field: string,
  value: string,
  line: number,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
  localTaskEpicId?: string,
): WorkflowReference[] {
  switch (field) {
    case "parent":
    case "blocked_by":
      return referenceArray(value, line, filePath, diagnostics, (item) =>
        parseTaskAddress(item, line, filePath, diagnostics, localTaskEpicId),
      );
    case "derives_from":
      return referenceArray(value, line, filePath, diagnostics, (item) =>
        parsePlanAddress(item, line, filePath, diagnostics),
      );
    case "satisfies":
      return referenceArray(value, line, filePath, diagnostics, (item) =>
        parsePlanAddress(item, line, filePath, diagnostics, true),
      );
    default:
      return [];
  }
}

function scalarField(
  line: SourceLine,
): { readonly name: string; readonly value: string } | undefined {
  const match = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s+(.*))?$/.exec(
    line.content.trim(),
  );
  return match ? { name: match[1]!, value: match[2] ?? "" } : undefined;
}

function sourceValueSpan(
  line: SourceLine,
  name: string,
  value: string,
  lastLine?: SourceLine,
): SourceSpan | undefined {
  if (!line.content.startsWith(name)) return undefined;
  let valueStart = name.length;
  while (/\s/.test(line.content[valueStart] ?? "")) valueStart += 1;
  const start = line.contentSpan.start + valueStart;
  return {
    start,
    end: lastLine ? lastLine.contentSpan.end : start + value.length,
  };
}

function sourceValueIndentation(line: SourceLine, name: string): number {
  let valueStart = name.length;
  while (/\s/.test(line.content[valueStart] ?? "")) valueStart += 1;
  return line.indentation.length + valueStart;
}

function alignedWorkflowField(name: string, value: string): string {
  return `${name}${" ".repeat(13 - name.length)}${value}`.trimEnd();
}

function markBlockRoles(
  roles: Map<number, FormatRole> | undefined,
  block: BlockTextResult,
  indentation: number,
  suppressedLines?: Set<number>,
): void {
  if (!roles) return;
  for (const [index, logicalLine] of block.logicalLines.entries()) {
    const next = block.logicalLines[index + 1];
    const lastLineNumber =
      logicalLine.continuationLineNumbers.at(-1) ?? logicalLine.lineNumber;
    roles.set(logicalLine.lineNumber, {
      indentation,
      content: logicalLine.text,
      wrapAsValue: false,
      continuationIndentation: indentation + logicalLine.hangingIndentation,
      prose: {
        verbatim: logicalLine.verbatim,
        hardBreak:
          !logicalLine.verbatim &&
          next !== undefined &&
          next.lineNumber === lastLineNumber + 1 &&
          endsWithHardBreak(logicalLine.text),
      },
    });
    for (const number of logicalLine.continuationLineNumbers)
      suppressedLines?.add(number);
  }
}

function formatProseLine(role: FormatRole): string[] {
  const rendered = `${" ".repeat(role.indentation)}${role.content}`;
  const trimmed = rendered.trimEnd();
  if (role.prose?.hardBreak) return [trimmed];
  if (role.prose?.verbatim) return [trimmed];
  return wrapBlockTextLine(
    trimmed,
    role.continuationIndentation ?? role.indentation,
  );
}

const artifactPrintWidth = 120;

function wrapArtifactLine(
  line: string,
  wrapAsValue: boolean,
  continuationIndentation?: number,
  softWrapInline = false,
): string[] {
  const text = line.trimEnd();
  if (!wrapAsValue)
    return wrapBlockTextLine(
      text,
      continuationIndentation ?? /^\s*/.exec(text)![0].length,
    );
  if (softWrapInline)
    return wrapSoftMarkedInlineLine(text, continuationIndentation);
  if (text.length <= artifactPrintWidth && !text.includes("\n")) return [text];

  if (wrapAsValue) {
    const array = /^(\s*[A-Za-z][A-Za-z0-9_-]*\s+)\[([^\]]*)\]$/.exec(text);
    if (array) {
      const prefix = array[1]!;
      const items = array[2]!.split(",").map((item) => item.trim());
      if (items.every(Boolean))
        return [
          `${prefix}[`,
          ...items.flatMap((item, index) =>
            wrapArrayItem(
              item,
              prefix.length,
              index < items.length - 1 ? "," : "",
            ),
          ),
          `${" ".repeat(prefix.length)}]`,
        ];
    }
  }

  const fieldPrefix = wrapAsValue
    ? /^(\s*[A-Za-z][A-Za-z0-9_-]*\s+)([\s\S]*)$/.exec(text)
    : undefined;
  const prefix = fieldPrefix?.[1] ?? /^\s*/.exec(text)![0];
  const value = fieldPrefix?.[2] ?? text.slice(prefix.length);
  const continuation = continuationIndentation ?? prefix.length;
  const firstLineWidth = artifactPrintWidth - prefix.length;
  return wrapValueWithSeparators(prefix, value, continuation, firstLineWidth);
}

function wrapValueWithSeparators(
  prefix: string,
  value: string,
  continuation: number,
  firstWidth: number,
): string[] {
  const output: string[] = [];
  for (const [paragraphIndex, paragraph] of value.split("\n").entries()) {
    let first = paragraphIndex === 0;
    let continuationColumn = continuation;
    let remaining = paragraph;

    while (
      remaining.length >
      (first ? firstWidth : artifactPrintWidth - continuationColumn)
    ) {
      const available = first
        ? firstWidth
        : artifactPrintWidth - continuationColumn;
      const linePrefix = first ? prefix : " ".repeat(continuationColumn);
      const atomicRanges = atomicTagRanges(remaining);
      let selectedBoundary:
        | { readonly end: number; readonly chunk: string }
        | undefined;
      let fallbackBoundary:
        | { readonly end: number; readonly chunk: string }
        | undefined;
      const whitespace = /\s+/gu;
      for (const match of remaining.matchAll(whitespace)) {
        const start = match.index;
        const end = start + match[0].length;
        if (start === 0 || end >= remaining.length) continue;

        const chunk = remaining.slice(0, end);
        if (chunk.length <= available) {
          fallbackBoundary = { end, chunk };
          if (!splitsAtomicRange(atomicRanges, start))
            selectedBoundary = { end, chunk };
        }
      }
      selectedBoundary ??= fallbackBoundary;

      if (selectedBoundary) {
        output.push(`${linePrefix}${selectedBoundary.chunk}`);
        remaining = remaining.slice(selectedBoundary.end);
        first = false;
        continue;
      }

      let separatorSplit: number | undefined;
      let separatorOffset = 0;
      for (const codePoint of remaining) {
        if (separatorOffset + codePoint.length > available) break;
        separatorOffset += codePoint.length;
      }
      for (const match of remaining.matchAll(whitespace)) {
        const start = match.index;
        const end = start + match[0].length;
        if (start > 0 && start < separatorOffset && separatorOffset < end) {
          separatorSplit = separatorOffset;
          break;
        }
      }
      if (separatorSplit !== undefined) {
        output.push(`${linePrefix}${remaining.slice(0, separatorSplit)}`);
        remaining = remaining.slice(separatorSplit);
        first = false;
        continue;
      }

      const characters = Array.from(remaining);
      let bestCut = 0;
      const maxCut = Math.min(characters.length - 1, available);
      for (let cut = 1; cut <= maxCut; cut += 1) {
        if (/\s/u.test(characters[cut]!)) continue;
        const chunk = characters.slice(0, cut).join("");
        if (chunk.length <= available) bestCut = cut;
      }
      if (bestCut === 0) {
        let cut = 0;
        let width = 0;
        while (
          cut < characters.length - 1 &&
          width + characters[cut]!.length <= available
        ) {
          width += characters[cut]!.length;
          cut += 1;
        }
        if (cut === 0) {
          output.push(`${linePrefix}${remaining}`);
          remaining = "";
          first = false;
          break;
        }
        output.push(`${linePrefix}${characters.slice(0, cut).join("")}`);
        remaining = characters.slice(cut).join("");
        first = false;
        continuationColumn = /^\s+$/u.test(characters.slice(0, cut).join(""))
          ? continuation
          : continuation + 1;
        continue;
      }

      const chunk = characters.slice(0, bestCut).join("");
      output.push(`${linePrefix}${chunk}`);
      remaining = characters.slice(bestCut).join("");
      first = false;
      continuationColumn = continuation + 1;
    }

    output.push(
      `${first ? prefix : " ".repeat(continuationColumn)}${remaining}`,
    );
  }
  return output;
}

function wrapArrayItem(
  item: string,
  indentation: number,
  suffix: string,
): string[] {
  const output: string[] = [];
  let remaining = Array.from(item);
  let continuationIndentation = indentation;

  while (
    remaining.join("").length + suffix.length >
    artifactPrintWidth - continuationIndentation
  ) {
    const prefix = " ".repeat(continuationIndentation);
    const available = artifactPrintWidth - continuationIndentation;
    let bestCut = 0;
    const maxCut = Math.min(remaining.length - 1, available);
    for (let cut = 1; cut <= maxCut; cut += 1) {
      const chunk = remaining.slice(0, cut).join("");
      if (chunk.length <= available) bestCut = cut;
    }
    if (bestCut === 0) return [`${prefix}${item}${suffix}`];
    const chunk = remaining.slice(0, bestCut).join("");
    output.push(`${prefix}${chunk}`);
    remaining = remaining.slice(bestCut);
    continuationIndentation = indentation + 1;
  }

  output.push(
    `${" ".repeat(continuationIndentation)}${remaining.join("")}${suffix}`,
  );
  return output;
}

function wrapSoftMarkedInlineLine(
  line: string,
  continuationIndentation?: number,
): string[] {
  const heading = /^(\s*[ODCQV]\d+\s{2})([\s\S]*)$/.exec(line);
  if (!heading) return wrapArtifactLine(line, true);

  const prefix = heading[1]!;
  const value = heading[2]!;
  const baseContinuationColumn = continuationIndentation ?? prefix.length;
  const output: string[] = [];
  for (const [paragraphIndex, paragraph] of value.split("\n").entries()) {
    let first = paragraphIndex === 0;
    let remaining = Array.from(paragraph);
    let lineIndentation = first ? prefix.length : baseContinuationColumn;
    let linePrefix = first ? prefix : " ".repeat(lineIndentation);
    while (remaining.join("").length > artifactPrintWidth - lineIndentation) {
      const available = artifactPrintWidth - lineIndentation;
      const atomicRanges = atomicTagRanges(remaining.join(""));
      const offsets =
        atomicRanges.length === 0 ? undefined : codePointOffsets(remaining);
      let selectedEnd = 0;
      let fallbackEnd = 0;
      let prefixWidth = 0;
      for (let index = 0; index < remaining.length; index += 1) {
        prefixWidth += remaining[index]!.length;
        if (!/\s/u.test(remaining[index]!)) continue;
        const end = index + 1;
        if (end < remaining.length && prefixWidth <= available) {
          fallbackEnd = end;
          if (
            offsets === undefined ||
            !splitsAtomicRange(atomicRanges, offsets[index]!)
          )
            selectedEnd = end;
        }
      }
      selectedEnd ||= fallbackEnd;

      let cut = selectedEnd;
      const tokenSplit = cut === 0;
      if (cut === 0) {
        let width = 0;
        while (
          cut < remaining.length - 1 &&
          width + remaining[cut]!.length <= available
        ) {
          width += remaining[cut]!.length;
          cut += 1;
        }
      }
      if (cut === 0) break;
      const chunk = remaining.slice(0, cut).join("");
      output.push(`${linePrefix}${chunk}`);
      remaining = remaining.slice(cut);
      first = false;
      const finalCodePoint = Array.from(chunk).at(-1);
      const nextCodePoint = remaining[0];
      const physicalWidth = lineIndentation + chunk.length;
      if (
        tokenSplit &&
        (physicalWidth === artifactPrintWidth ||
          (physicalWidth === artifactPrintWidth - 1 &&
            finalCodePoint?.length === 2 &&
            nextCodePoint?.length === 2))
      ) {
        lineIndentation = baseContinuationColumn + 1;
      } else {
        lineIndentation = baseContinuationColumn;
      }
      linePrefix = " ".repeat(lineIndentation);
    }
    output.push(`${linePrefix}${remaining.join("")}`);
  }
  return output;
}

function wrapSoftMarkedTokenLine(line: string): string[] {
  const prefix = /^\s*/.exec(line)![0];
  let remaining = Array.from(line.slice(prefix.length));
  const output: string[] = [];
  let continuationIndentation = prefix.length;

  while (
    remaining.join("").length >
    artifactPrintWidth - continuationIndentation
  ) {
    const available = artifactPrintWidth - continuationIndentation;
    const maxCut = Math.min(remaining.length - 1, available);
    if (maxCut === 0) return [line];
    const chunk = remaining.slice(0, maxCut).join("");
    output.push(`${" ".repeat(continuationIndentation)}${chunk}`);
    remaining = remaining.slice(maxCut);
    continuationIndentation = prefix.length + 1;
  }

  output.push(`${" ".repeat(continuationIndentation)}${remaining.join("")}`);
  return output;
}

function codePointOffsets(characters: readonly string[]): number[] {
  const offsets = [0];
  let position = 0;
  for (const character of characters) {
    position += character.length;
    offsets.push(position);
  }
  return offsets;
}

function isProseWordCut(characters: readonly string[], cut: number): boolean {
  return (
    /\s/u.test(characters[cut - 1]!) &&
    !/\s/u.test(characters[cut]!) &&
    (cut < 2 || !/\s/u.test(characters[cut - 2]!)) &&
    !proseBlockStart.test(characters.slice(cut, cut + 12).join(""))
  );
}

function wrapBlockTextLine(line: string, continuation: number): string[] {
  // The formatter measures physical lines by JavaScript string length.
  if (line.length <= artifactPrintWidth) return [line];

  const firstIndentation = /^ */.exec(line)![0].length;
  const output: string[] = [];
  let remaining = Array.from(line.slice(firstIndentation));
  let lineIndentation = firstIndentation;
  let first = true;
  let lastCutAtWord = false;

  while (lineIndentation + remaining.join("").length > artifactPrintWidth) {
    const available = artifactPrintWidth - lineIndentation;
    const atomicRanges = atomicTagRanges(remaining.join(""));
    const offsets =
      atomicRanges.length === 0 ? undefined : codePointOffsets(remaining);
    let bestCut = 0;
    let wordCut = 0;
    let looseWordCut = 0;
    let fallbackWordCut = 0;
    let fallbackLooseWordCut = 0;
    // A word wrap leaves no trailing whitespace, so the space at the cut needs no column.
    const maxCut = Math.min(remaining.length - 1, available + 1);
    for (let cut = 1; cut <= maxCut; cut += 1) {
      const chunk = remaining.slice(0, cut).join("");
      if (lineIndentation + chunk.trimEnd().length > artifactPrintWidth)
        continue;
      bestCut = cut;
      const atomic =
        offsets !== undefined &&
        splitsAtomicRange(atomicRanges, offsets[cut]!);
      if (
        /\s/u.test(remaining[cut - 1]!) &&
        !proseBlockStart.test(remaining.slice(cut, cut + 12).join(""))
      ) {
        fallbackLooseWordCut = cut;
        if (!atomic) looseWordCut = cut;
      }
      if (isProseWordCut(remaining, cut)) {
        fallbackWordCut = cut;
        if (!atomic) wordCut = cut;
      }
    }
    wordCut ||= looseWordCut || fallbackWordCut || fallbackLooseWordCut;
    const cut = wordCut || bestCut;
    if (cut === 0) {
      // A single Unicode code point can exceed the remaining physical width.
      // Preserve its content and let the hard-line assertion identify it.
      return [line];
    }
    const chunk = remaining.slice(0, cut).join("");
    const cutAtWord = /\s$/u.test(chunk);
    output.push(
      `${" ".repeat(lineIndentation)}${cutAtWord ? chunk.trimEnd() : chunk}`,
    );
    remaining = remaining.slice(cut);
    lastCutAtWord = cutAtWord;
    if (!wordCut) lineIndentation = continuation + 1;
    else if (first) lineIndentation = continuation;
    first = false;
  }

  // A last line of one word reads as an orphan: bring the word before it down.
  const widow = remaining.join("");
  const previous = output.at(-1);
  if (previous !== undefined && lastCutAtWord && !/\s/u.test(widow)) {
    const prevRanges = atomicTagRanges(previous);
    const minBoundary = /^ */.exec(previous)![0].length;
    let boundary = previous.lastIndexOf(" ");
    while (boundary > minBoundary && splitsAtomicRange(prevRanges, boundary))
      boundary = previous.lastIndexOf(" ", boundary - 1);
    const moved = previous.slice(boundary + 1);
    if (
      boundary > minBoundary &&
      !proseBlockStart.test(moved) &&
      lineIndentation + moved.length + 1 + widow.length <= artifactPrintWidth
    ) {
      output[output.length - 1] = previous.slice(0, boundary).trimEnd();
      remaining = Array.from(`${moved} ${widow}`);
    }
  }
  output.push(`${" ".repeat(lineIndentation)}${remaining.join("")}`);
  return output;
}

interface InternalArtifactResult<T> {
  readonly result: WorkflowArtifactResult<T>;
  readonly formatRoles?: ReadonlyMap<number, FormatRole>;
  readonly layout: ParsedLayout;
  readonly sourceFields?: readonly WorkflowArtifactSourceField[];
  readonly suppressedLines?: ReadonlySet<number>;
  readonly orderedFieldGroups?: readonly OrderedFieldGroup[];
}

const epicContractFields = [
  "title",
  "status",
  "description",
  "blocked_by",
  "derives_from",
] as const;

/** The Epic loop's text sections, in their fixed order after `skill`. */
export const epicLoopTextFields = [
  "run",
  "instructions",
  "cadence",
  "stops",
] as const;

const epicLoopFields = ["skill", ...epicLoopTextFields] as const;

/**
 * The fixed order of Epic fields: contract fields (rank 0, any order among
 * themselves), then `skill` and the loop sections, then notes.
 */
export const epicFieldRank: ReadonlyMap<string, number> = new Map([
  ...epicContractFields.map((name) => [name, 0] as const),
  ...epicLoopFields.map((name, index) => [name, index + 1] as const),
  ["note", epicLoopFields.length + 1],
]);

/** An Epic field holding inline or block text. */
export type EpicTextField = "description" | (typeof epicLoopTextFields)[number];

function isEpicTextField(name: string): name is EpicTextField {
  return (
    name === "description" ||
    (epicLoopTextFields as readonly string[]).includes(name)
  );
}

interface NoteParseContext {
  readonly lines: readonly SourceLine[];
  readonly filePath: string;
  readonly ownerId: string;
  readonly sourceWidth: IndentationWidth;
  readonly indentationWidth: IndentationWidth;
  readonly legacyWrapMode: boolean;
  readonly diagnostics: WorkflowArtifactDiagnostic[];
  readonly notes: EpicNote[];
  readonly sourceFields: WorkflowArtifactSourceField[];
  readonly formatRoles: Map<number, FormatRole>;
  readonly suppressedLines: Set<number>;
}

/** Read one `note <timestamp>` block at `index`; returns the index after it. */
function parseNote(
  context: NoteParseContext,
  index: number,
  timestamp: string,
): number {
  const { lines, filePath, diagnostics, notes } = context;
  const line = lines[index]!;
  const block = blockText(
    lines,
    index + 1,
    line.indentation.length + context.sourceWidth,
    context.legacyWrapMode,
  );
  if (!timestampIsValid(timestamp))
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_NOTE_TIMESTAMP",
      line.number,
      "Note timestamp must be an ISO-8601 date-time with a UTC offset.",
    );
  else {
    const earlier = notes.at(-1);
    if (
      earlier &&
      timestampIsValid(earlier.timestamp) &&
      Date.parse(timestamp) < Date.parse(earlier.timestamp)
    )
      diagnostic(
        diagnostics,
        filePath,
        "EPIC_NOTE_ORDER",
        line.number,
        `Notes are append-only: ${timestamp} is earlier than the note before it (${earlier.timestamp}).`,
      );
  }
  if (!block.text.trim())
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_NOTE_EMPTY",
      line.number,
      "A note needs an indented plain-text body.",
    );
  notes.push({ timestamp, text: block.text, line: line.number });
  const lastBlockLine = block.lineNumbers.at(-1);
  context.sourceFields.push({
    owner: "epic",
    ownerId: context.ownerId,
    name: "note",
    line: line.number,
    span: {
      start: line.span.start,
      end: lastBlockLine ? lines[lastBlockLine - 1]!.span.end : line.span.end,
    },
  });
  context.formatRoles.set(line.number, {
    indentation: 0,
    content: `note ${timestamp}`,
  });
  markBlockRoles(
    context.formatRoles,
    block,
    context.indentationWidth,
    context.suppressedLines,
  );
  return block.next;
}

const epicLogPathPattern = (): RegExp =>
  new RegExp(
    `^${escapeRegExp(RECORDS_DIR)}/tasks/([A-Za-z][A-Za-z0-9_-]*)/log\\.task$`,
  );

/** The repository path of an Epic's log file. */
export function epicLogPath(epicId: string): string {
  return `${RECORDS_DIR}/tasks/${epicId}/log.task`;
}

/** The repository path of an Epic's file. */
export function epicFilePath(epicId: string): string {
  return `${RECORDS_DIR}/tasks/${epicId}/epic.task`;
}

/**
 * Which codec reads a `.task` file under `RECORDS_DIR/tasks/`: `epic.task` is an
 * Epic, `log.task` an Epic's log, any other name a phase.
 */
export function workflowTaskFileKind(
  path: string,
): "epic" | "epic-log" | "phase-tasks" {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name === "epic.task"
    ? "epic"
    : name === "log.task"
      ? "epic-log"
      : "phase-tasks";
}

function internalEpicLog(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
  indentationWidth: IndentationWidth = 4,
): InternalArtifactResult<EpicLogModel> {
  observer?.onLayoutParse?.("epic");
  const layout = parseLayout(source);
  const sourceWidth = epicSourceIndentationWidth(layout);
  const diagnostics: WorkflowArtifactDiagnostic[] = layout.syntaxIssues.map(
    (issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      severity: "error",
      filePath,
      line: issue.line,
      message: issue.message,
    }),
  );
  const lines = layout.lines;
  const formatRoles = new Map<number, FormatRole>();
  const sourceFields: WorkflowArtifactSourceField[] = [];
  const suppressedLines = new Set<number>();
  const pathId = epicLogPathPattern().exec(filePath)?.[1];
  if (!pathId || isPrunedDirectory(filePath))
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_LOG_PATH",
      1,
      `Expected a repository path shaped like ${RECORDS_DIR}/tasks/<epic-id>/log.task.`,
    );
  const firstIndex = lines.findIndex((line) => !isBlank(line));
  const headerLine = firstIndex >= 0 ? lines[firstIndex]! : undefined;
  const header = headerLine
    ? /^log\s+([A-Za-z][A-Za-z0-9_-]*)$/.exec(headerLine.content.trim())
    : undefined;
  if (!header || !headerLine)
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_LOG_HEADER",
      headerLine?.number ?? 1,
      "Expected `log <epic-id>` as the first non-blank line.",
    );
  const epicId = pathId ?? header?.[1] ?? "";
  if (headerLine && header) {
    formatRoles.set(headerLine.number, {
      indentation: 0,
      content: `log ${header[1]!}`,
    });
    if (pathId && header[1] !== pathId)
      diagnostic(
        diagnostics,
        filePath,
        "EPIC_LOG_ID_PATH_MISMATCH",
        headerLine.number,
        `Log ${header[1]} does not match its directory's Epic ${pathId}.`,
      );
  }
  const notes: EpicNote[] = [];
  const context: NoteParseContext = {
    lines,
    filePath,
    ownerId: epicId,
    sourceWidth,
    indentationWidth,
    legacyWrapMode: hasLegacyWrapMarkers(lines),
    diagnostics,
    notes,
    sourceFields,
    formatRoles,
    suppressedLines,
  };
  let index = headerLine ? firstIndex + 1 : 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const field = scalarField(line);
    if (field?.name === "note" && line.indentation.length === 0) {
      index = parseNote(context, index, field.value);
      continue;
    }
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_LOG_FIELD",
      line.number,
      `An Epic log holds only notes (\`note <timestamp>\` and an indented body): ${line.content.trim()}.`,
    );
    index += 1;
  }
  const admitted = decodeWorkflowModelProjection(
    "epic-log",
    {
      kind: "epic-log",
      epicId,
      line: headerLine?.number ?? 1,
      filePath,
      notes,
    },
    filePath,
    observer?.onSchemaDecode,
  );
  diagnostics.push(...admitted.diagnostics);
  const model = admitted.admitted
    ? admitted.model
    : {
        kind: "epic-log" as const,
        epicId,
        line: headerLine?.number ?? 1,
        filePath,
        notes: [],
      };
  return {
    result: { model, diagnostics },
    formatRoles,
    layout,
    sourceFields,
    suppressedLines,
  };
}

function internalEpicTask(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
  indentationWidth: IndentationWidth = 4,
): InternalArtifactResult<EpicModel> {
  observer?.onLayoutParse?.("epic");
  const layout = parseLayout(source);
  const sourceWidth = epicSourceIndentationWidth(layout);
  const diagnostics: WorkflowArtifactDiagnostic[] = layout.syntaxIssues.map(
    (issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      severity: "error",
      filePath,
      line: issue.line,
      message: issue.message,
    }),
  );
  const lines = layout.lines;
  const legacyWrapMode = hasLegacyWrapMarkers(lines);
  const formatRoles = new Map<number, FormatRole>();
  const sourceFields: WorkflowArtifactSourceField[] = [];
  const suppressedLines = new Set<number>();
  const pathMatch = new RegExp(
    `^${escapeRegExp(RECORDS_DIR)}/tasks/([A-Za-z][A-Za-z0-9_-]*)/epic\\.task$`,
  ).exec(filePath);
  const pathId = pathMatch?.[1];
  if (!pathId || isPrunedDirectory(filePath))
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_PATH",
      1,
      `Expected a repository path shaped like ${RECORDS_DIR}/tasks/<epic-id>/epic.task.`,
    );
  const firstIndex = lines.findIndex((line) => !isBlank(line));
  const headerLine = firstIndex >= 0 ? lines[firstIndex]! : undefined;
  const header = headerLine
    ? /^epic\s+([A-Za-z][A-Za-z0-9_-]*)$/.exec(headerLine.content.trim())
    : undefined;
  if (!header || !headerLine)
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_HEADER",
      headerLine?.number ?? 1,
      "Expected `epic <id>` as the first non-blank line.",
    );
  const id = pathId ?? header?.[1] ?? "";
  if (headerLine && header) {
    formatRoles.set(headerLine.number, {
      indentation: 0,
      content: alignedWorkflowField("epic", header[1]!),
    });
    if (pathId && header[1] !== pathId)
      diagnostic(
        diagnostics,
        filePath,
        "EPIC_ID_PATH_MISMATCH",
        headerLine.number,
        `Epic ID ${header[1]} does not match its directory ID ${pathId}.`,
      );
  }

  let title = "";
  let status = "";
  let skill: string | undefined;
  let blockedBy: WorkflowTaskReference[] = [];
  let derivesFrom: WorkflowPlanReference[] = [];
  const texts = new Map<EpicTextField, string>();
  const notes: EpicNote[] = [];
  const seen = new Set<string>();
  let titleCount = 0;
  let statusCount = 0;
  let latestField: { readonly name: string; readonly rank: number } = {
    name: "epic",
    rank: 0,
  };
  let index = headerLine ? firstIndex + 1 : 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const field = scalarField(line);
    if (!field) {
      diagnostic(
        diagnostics,
        filePath,
        "EPIC_FIELD",
        line.number,
        `Unrecognized Epic line: ${line.content.trim()}.`,
      );
      index += 1;
      continue;
    }
    const rank = epicFieldRank.get(field.name);
    if (rank === undefined) {
      diagnostic(
        diagnostics,
        filePath,
        "UNKNOWN_EPIC_FIELD",
        line.number,
        `Unrecognized Epic field: ${field.name}.`,
      );
      index += 1;
      continue;
    }
    if (rank < latestField.rank)
      diagnostic(
        diagnostics,
        filePath,
        "EPIC_FIELD_ORDER",
        line.number,
        `Epic field ${field.name} must come before ${latestField.name}; the order is the contract fields, then ${epicLoopFields.join(", ")}, then notes.`,
      );
    else latestField = { name: field.name, rank };
    const previous = field.name !== "note" && seen.has(field.name);
    if (previous)
      diagnostic(
        diagnostics,
        filePath,
        "DUPLICATE_EPIC_FIELD",
        line.number,
        `Epic field ${field.name} appears more than once.`,
      );
    seen.add(field.name);
    if (field.name === "note") {
      index = parseNote(
        {
          lines,
          filePath,
          ownerId: id,
          sourceWidth,
          indentationWidth,
          legacyWrapMode,
          diagnostics,
          notes,
          sourceFields,
          formatRoles,
          suppressedLines,
        },
        index,
        field.value,
      );
      continue;
    }
    let fieldValue = field.value;
    let consumedNext = index + 1;
    const arrayField =
      field.name === "blocked_by" || field.name === "derives_from";
    if (
      arrayField &&
      fieldValue.trimStart().startsWith("[") &&
      !fieldValue.includes("]")
    ) {
      const folded = foldInlineContinuations(
        lines,
        consumedNext,
        sourceValueIndentation(line, field.name),
        fieldValue,
        legacyWrapMode,
        true,
      );
      fieldValue = folded.value;
      while (consumedNext < folded.next)
        suppressedLines.add(lines[consumedNext++]!.number);
    } else if (fieldValue && !arrayField) {
      const folded = foldInlineContinuations(
        lines,
        consumedNext,
        sourceValueIndentation(line, field.name),
        fieldValue,
        legacyWrapMode,
      );
      fieldValue = folded.value;
      while (consumedNext < folded.next)
        suppressedLines.add(lines[consumedNext++]!.number);
    }
    const textField = isEpicTextField(field.name) ? field.name : undefined;
    const block = textField
      ? blockText(
          lines,
          consumedNext,
          line.indentation.length + sourceWidth,
          legacyWrapMode,
        )
      : undefined;
    if (field.name === "title") {
      titleCount += 1;
      title = fieldValue;
      if (!previous)
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: "title",
          line: line.number,
          span: line.span,
          valueSpan: workflowFieldValueSpan(line, field.name, field.value),
        });
      formatRoles.set(line.number, {
        indentation: 0,
        content: alignedWorkflowField("title", fieldValue),
      });
      if (!fieldValue)
        diagnostic(
          diagnostics,
          filePath,
          "EPIC_TITLE",
          line.number,
          "Epic title must not be empty.",
        );
    } else if (field.name === "status") {
      statusCount += 1;
      status = fieldValue;
      if (!previous)
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: "status",
          line: line.number,
          span: line.span,
          valueSpan: workflowFieldValueSpan(line, field.name, field.value),
        });
      formatRoles.set(line.number, {
        indentation: 0,
        content: alignedWorkflowField("status", fieldValue),
      });
      if (!fieldValue)
        diagnostic(
          diagnostics,
          filePath,
          "EPIC_STATUS",
          line.number,
          "Epic status must not be empty.",
        );
    } else if (textField) {
      if (fieldValue && block!.text.trim()) {
        diagnostic(
          diagnostics,
          filePath,
          textField === "description"
            ? "EPIC_DESCRIPTION_BOTH"
            : "EPIC_TEXT_BOTH",
          line.number,
          `Epic ${textField} cannot combine inline and multiline text.`,
        );
      }
      texts.set(textField, fieldValue || block!.text);
      if (!previous) {
        const lastBlockLine = block!.lineNumbers.at(-1);
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: textField,
          line: line.number,
          span: {
            start: line.span.start,
            end: lastBlockLine
              ? lines[lastBlockLine - 1]!.span.end
              : line.span.end,
          },
        });
      }
      formatRoles.set(line.number, {
        indentation: 0,
        content: fieldValue
          ? alignedWorkflowField(textField, fieldValue)
          : textField,
      });
      markBlockRoles(formatRoles, block!, indentationWidth, suppressedLines);
      index = block!.next;
      continue;
    } else if (field.name === "skill") {
      skill = fieldValue;
      if (!previous)
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: "skill",
          line: line.number,
          span: line.span,
          valueSpan: workflowFieldValueSpan(line, field.name, field.value),
        });
      formatRoles.set(line.number, {
        indentation: 0,
        content: alignedWorkflowField("skill", fieldValue),
      });
      if (
        !/^[A-Za-z][A-Za-z0-9_-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/.test(fieldValue)
      )
        diagnostic(
          diagnostics,
          filePath,
          "EPIC_SKILL",
          line.number,
          "Epic skill must look like LIBRARY@REVISION: the folder name of a skills root, then the git revision that wrote the loop, such as workflow@9b1dd09.",
        );
    } else if (field.name === "blocked_by") {
      if (!previous)
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: "blocked_by",
          line: line.number,
          span: {
            start: line.span.start,
            end: lines[consumedNext - 1]!.span.end,
          },
          valueSpan: workflowFieldValueSpan(
            line,
            field.name,
            field.value,
            consumedNext > index + 1 ? lines[consumedNext - 1] : undefined,
          ),
        });
      formatRoles.set(line.number, {
        indentation: 0,
        content: alignedWorkflowField(
          "blocked_by",
          canonicalReferenceArray(fieldValue),
        ),
      });
      blockedBy = typedReferenceArray(
        field.name,
        fieldValue,
        line.number,
        filePath,
        diagnostics,
      ) as WorkflowTaskReference[];
    } else {
      if (!previous)
        sourceFields.push({
          owner: "epic",
          ownerId: id,
          name: "derives_from",
          line: line.number,
          span: {
            start: line.span.start,
            end: lines[consumedNext - 1]!.span.end,
          },
          valueSpan: workflowFieldValueSpan(
            line,
            field.name,
            field.value,
            consumedNext > index + 1 ? lines[consumedNext - 1] : undefined,
          ),
        });
      formatRoles.set(line.number, {
        indentation: 0,
        content: alignedWorkflowField(
          "derives_from",
          canonicalReferenceArray(fieldValue),
        ),
      });
      derivesFrom = typedReferenceArray(
        field.name,
        fieldValue,
        line.number,
        filePath,
        diagnostics,
      ) as WorkflowPlanReference[];
    }
    index = consumedNext;
  }
  if (titleCount !== 1)
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_TITLE_CARDINALITY",
      headerLine?.number ?? 1,
      "Epic must have exactly one title.",
    );
  if (statusCount !== 1)
    diagnostic(
      diagnostics,
      filePath,
      "EPIC_STATUS_CARDINALITY",
      headerLine?.number ?? 1,
      "Epic must have exactly one status.",
    );

  const projection: unknown = {
    kind: "epic",
    id,
    line: headerLine?.number ?? 1,
    filePath,
    title,
    status,
    ...(texts.has("description")
      ? { description: texts.get("description") }
      : {}),
    blockedBy,
    derivesFrom,
    ...(skill !== undefined ? { skill } : {}),
    ...Object.fromEntries(
      epicLoopTextFields.flatMap((name) =>
        texts.has(name) ? [[name, texts.get(name)]] : [],
      ),
    ),
    ...(notes.length ? { notes } : {}),
  };
  const admitted = decodeWorkflowModelProjection(
    "epic",
    projection,
    filePath,
    observer?.onSchemaDecode,
  );
  diagnostics.push(...admitted.diagnostics);
  const model = admitted.admitted
    ? admitted.model
    : {
        kind: "epic" as const,
        id,
        line: headerLine?.number ?? 1,
        filePath,
        title: "",
        status: "",
        blockedBy: [],
        derivesFrom: [],
      };
  return {
    result: { model, diagnostics },
    formatRoles,
    layout,
    sourceFields,
    suppressedLines,
  };
}

function dateIsValid(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

/**
 * Whether a value is a timestamp notes, comments and `deleted_at` accept: an
 * ISO-8601 date-time with seconds and a UTC offset, on a real date and time.
 */
export function isWorkflowTimestamp(value: string): boolean {
  return timestampIsValid(value);
}

function timestampIsValid(value: string): boolean {
  const match =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!match || !dateIsValid(match[1]!)) return false;
  const [hour, minute, second] = [match[2], match[3], match[4]].map(Number);
  const offsetHour = match[5] === undefined ? 0 : Number(match[5]);
  const offsetMinute = match[6] === undefined ? 0 : Number(match[6]);
  return (
    hour! < 24 &&
    minute! < 60 &&
    second! < 60 &&
    offsetHour < 24 &&
    offsetMinute < 60
  );
}

function parseTaskRecord(
  lines: readonly SourceLine[],
  start: number,
  epicId: string,
  filePath: string,
  diagnostics: WorkflowArtifactDiagnostic[],
  formatRoles: Map<number, FormatRole> | undefined,
  sourceFields: WorkflowArtifactSourceField[] | undefined,
  suppressedLines: Set<number> | undefined,
  sourceWidth: IndentationWidth,
  legacyWrapMode: boolean,
  indentationWidth: IndentationWidth,
  includeFormattingProjection: boolean,
): {
  readonly task: TaskModel;
  readonly next: number;
  readonly orderedFieldGroup?: OrderedFieldGroup;
} {
  const heading = lines[start]!;
  const headingContinuationIndentation = heading.indentation.length;
  const isHeadingContinuation = (candidateIndex: number) => {
    const candidate = lines[candidateIndex];
    const previous = lines[candidateIndex - 1];
    return (
      candidate !== undefined &&
      !isBlank(candidate) &&
      previous !== undefined &&
      isTokenSplitContinuation(
        previous,
        candidate,
        headingContinuationIndentation + 1,
      )
    );
  };
  let id = heading.content.trim();
  let fieldStart = start + 1;
  while (isHeadingContinuation(fieldStart)) {
    const continuation = lines[fieldStart]!;
    id += continuation.content.trim();
    suppressedLines?.add(continuation.number);
    fieldStart += 1;
  }
  formatRoles?.set(heading.number, {
    indentation: indentationWidth,
    content: id,
    softWrapToken: true,
  });
  const values = new Map<string, string>();
  const taskFieldNames = includeFormattingProjection
    ? new Map<number, string>()
    : undefined;
  const taskFieldStarts:
    | Array<{
        readonly name: string;
        readonly index: number;
      }>
    | undefined = includeFormattingProjection ? [] : undefined;
  const parents: WorkflowTaskReference[] = [];
  let blockedBy: WorkflowTaskReference[] = [];
  const blockedByItems: WorkflowItemBlocker[] = [];
  let derivesFrom: WorkflowPlanReference[] = [];
  let satisfies: WorkflowPlanReference[] = [];
  const labels: string[] = [];
  const comments: TaskComment[] = [];
  let supersededByLine: number | undefined;
  let description: string | undefined;
  let acceptance: string | undefined;
  let deletionReason: string | undefined;
  let index = fieldStart;
  const scalarNames = new Set([
    "title",
    "status",
    "superseded_by",
    "priority",
    "work_type",
    "assignee",
    "defer_until",
    "description",
    "acceptance",
    "deleted_at",
    "deletion_reason",
    "cleanup_when_unreferenced",
    "labels",
    "parent",
    "blocked_by",
    "derives_from",
    "satisfies",
  ]);
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    if (line.indentation.length <= heading.indentation.length) break;
    const field = scalarField(line);
    if (!field) {
      diagnostic(
        diagnostics,
        filePath,
        "TASK_FIELD",
        line.number,
        `Unrecognized task line: ${line.content.trim()}.`,
      );
      index += 1;
      continue;
    }
    if (
      !scalarNames.has(field.name) &&
      field.name !== "label" &&
      field.name !== "comment"
    ) {
      diagnostic(
        diagnostics,
        filePath,
        "UNKNOWN_TASK_FIELD",
        line.number,
        `Unrecognized task field: ${field.name}.`,
      );
      index += 1;
      continue;
    }
    taskFieldNames?.set(
      line.number,
      field.name === "label" ? "labels" : field.name,
    );
    taskFieldStarts?.push({
      name: field.name === "label" ? "labels" : field.name,
      index,
    });
    const repeatable = field.name === "comment";
    const fieldKey =
      field.name === "label" || field.name === "labels" ? "labels" : field.name;
    let fieldValue = field.value;
    let consumedNext = index + 1;
    const arrayField =
      field.name === "parent" ||
      field.name === "blocked_by" ||
      field.name === "derives_from" ||
      field.name === "satisfies" ||
      field.name === "labels";
    if (
      arrayField &&
      fieldValue.trimStart().startsWith("[") &&
      !fieldValue.includes("]")
    ) {
      const folded = foldInlineContinuations(
        lines,
        consumedNext,
        sourceValueIndentation(line, field.name),
        fieldValue,
        legacyWrapMode,
        true,
      );
      fieldValue = folded.value;
      while (consumedNext < folded.next) {
        suppressedLines?.add(lines[consumedNext]!.number);
        consumedNext += 1;
      }
    } else if (
      fieldValue &&
      field.name !== "comment" &&
      field.name !== "acceptance" &&
      field.name !== "deletion_reason"
    ) {
      const folded = foldInlineContinuations(
        lines,
        consumedNext,
        sourceValueIndentation(line, field.name),
        fieldValue,
        legacyWrapMode,
      );
      fieldValue = folded.value;
      while (consumedNext < folded.next) {
        suppressedLines?.add(lines[consumedNext]!.number);
        consumedNext += 1;
      }
    }
    if (!repeatable && values.has(fieldKey))
      diagnostic(
        diagnostics,
        filePath,
        "DUPLICATE_TASK_FIELD",
        line.number,
        `Task field ${fieldKey} appears more than once.`,
      );
    if (!repeatable) values.set(fieldKey, fieldValue);

    if (
      field.name === "description" ||
      field.name === "acceptance" ||
      field.name === "deletion_reason" ||
      field.name === "comment"
    ) {
      const block = blockText(
        lines,
        consumedNext,
        line.indentation.length + sourceWidth,
        legacyWrapMode,
      );
      const lastBlockLine =
        block.lineNumbers.at(-1) ??
        (consumedNext > index + 1
          ? lines[consumedNext - 2]?.number
          : undefined);
      sourceFields?.push({
        owner: "task",
        ownerId: id,
        name: field.name,
        line: line.number,
        ...(sourceValueSpan(line, field.name, field.value) === undefined
          ? {}
          : { valueSpan: sourceValueSpan(line, field.name, field.value) }),
        span: {
          start: line.span.start,
          end: lastBlockLine
            ? lines[lastBlockLine - 1]!.span.end
            : line.span.end,
        },
      });
      if (field.name === "comment") {
        if (!timestampIsValid(fieldValue))
          diagnostic(
            diagnostics,
            filePath,
            "TASK_COMMENT_TIMESTAMP",
            line.number,
            "Comment timestamp must be an ISO-8601 date-time with a UTC offset.",
          );
        else {
          const earlier = comments.at(-1);
          if (
            earlier &&
            timestampIsValid(earlier.timestamp) &&
            Date.parse(fieldValue) < Date.parse(earlier.timestamp)
          )
            diagnostic(
              diagnostics,
              filePath,
              "TASK_COMMENT_ORDER",
              line.number,
              `Task comments are append-only: ${fieldValue} is earlier than the comment before it (${earlier.timestamp}).`,
            );
        }
        comments.push({
          timestamp: fieldValue,
          text: block.text,
          line: line.number,
        });
        formatRoles?.set(line.number, {
          indentation: indentationWidth * 3,
          content: `comment ${fieldValue}`,
        });
      } else if (field.name === "description") {
        if (fieldValue && block.text.trim()) {
          diagnostic(
            diagnostics,
            filePath,
            "TASK_DESCRIPTION_BOTH",
            line.number,
            "Task description cannot combine inline and multiline text.",
          );
        }
        description = fieldValue || block.text;
        formatRoles?.set(line.number, {
          indentation: indentationWidth * 3,
          content: fieldValue ? `description ${fieldValue}` : "description",
        });
      } else {
        if (fieldValue)
          diagnostic(
            diagnostics,
            filePath,
            "TASK_TEXT_INLINE",
            line.number,
            `${field.name} uses an indented text block.`,
          );
        if (field.name === "acceptance") acceptance = block.text;
        if (field.name === "deletion_reason") deletionReason = block.text;
        formatRoles?.set(line.number, {
          indentation: indentationWidth * 3,
          content: field.name,
        });
      }
      markBlockRoles(formatRoles, block, indentationWidth * 3, suppressedLines);
      index = block.next;
      continue;
    }
    sourceFields?.push({
      owner: "task",
      ownerId: id,
      name: field.name === "label" ? "labels" : field.name,
      line: line.number,
      ...(sourceValueSpan(
        line,
        field.name,
        field.value,
        consumedNext > index + 1 ? lines[consumedNext - 1] : undefined,
      ) === undefined
        ? {}
        : {
            valueSpan: sourceValueSpan(
              line,
              field.name,
              field.value,
              consumedNext > index + 1 ? lines[consumedNext - 1] : undefined,
            ),
          }),
      span: {
        start: line.span.start,
        end:
          consumedNext > index + 1
            ? lines[consumedNext - 1]!.span.end
            : line.span.end,
      },
    });
    if (
      field.name === "parent" ||
      field.name === "blocked_by" ||
      field.name === "derives_from" ||
      field.name === "satisfies"
    ) {
      const split =
        field.name === "blocked_by"
          ? splitItemBlockers(fieldValue)
          : { value: fieldValue, items: [] };
      for (const address of split.items)
        blockedByItems.push({ address, line: line.number });
      const references = typedReferenceArray(
        field.name,
        split.value,
        line.number,
        filePath,
        diagnostics,
        epicId,
      );
      if (field.name === "parent") {
        parents.push(...(references as WorkflowTaskReference[]));
        if (references.length > 1)
          diagnostic(
            diagnostics,
            filePath,
            "TASK_PARENT_CARDINALITY",
            line.number,
            "A task may have at most one parent.",
          );
        if (
          (references as WorkflowTaskReference[]).some(
            (reference) => reference.epicId !== epicId,
          )
        ) {
          diagnostic(
            diagnostics,
            filePath,
            "TASK_PARENT_EPIC",
            line.number,
            "A task parent must belong to the same Epic.",
          );
        }
      } else if (field.name === "blocked_by")
        blockedBy = references as WorkflowTaskReference[];
      else if (field.name === "derives_from")
        derivesFrom = references as WorkflowPlanReference[];
      else satisfies = references as WorkflowPlanReference[];
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `${field.name} ${canonicalReferenceArray(fieldValue)}`,
      });
      index = consumedNext;
      continue;
    }
    if (field.name === "labels") {
      const parsedLabels = parseLabelArray(
        fieldValue,
        line.number,
        filePath,
        diagnostics,
      );
      labels.push(...parsedLabels);
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `labels [${parsedLabels.join(", ")}]`,
      });
    } else if (field.name === "label") {
      labels.push(fieldValue);
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `labels [${fieldValue}]`.trimEnd(),
      });
      if (!identifierPattern.test(fieldValue))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_LABEL",
          line.number,
          "label must be an identifier.",
        );
    } else if (field.name === "title") {
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `title ${fieldValue}`.trimEnd(),
      });
      if (!fieldValue)
        diagnostic(
          diagnostics,
          filePath,
          "TASK_TITLE",
          line.number,
          "Task title must not be empty.",
        );
    } else if (field.name === "status") {
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `status ${fieldValue}`,
      });
      if (!taskStatuses.has(fieldValue))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_STATUS",
          line.number,
          "Task status must be draft, open, in_progress, review, done, or tombstone.",
        );
    } else if (field.name === "priority") {
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `priority ${fieldValue}`,
      });
      if (!isTaskPriority(fieldValue))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_PRIORITY",
          line.number,
          "Task priority must be low, medium, high, or max.",
        );
    } else if (field.name === "superseded_by") {
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `superseded_by ${fieldValue}`.trimEnd(),
      });
      supersededByLine = line.number;
      if (!/^@\S+$/.test(fieldValue))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_SUPERSEDED_BY",
          line.number,
          "superseded_by names one record: @<kind>.<name>.",
        );
    } else if (field.name === "work_type" || field.name === "assignee") {
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `${field.name} ${fieldValue}`.trimEnd(),
      });
      if (!identifierPattern.test(fieldValue))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_IDENTIFIER",
          line.number,
          `${field.name} must be a non-empty identifier.`,
        );
    } else if (field.name === "defer_until") {
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `defer_until ${fieldValue}`,
      });
      if (!dateIsValid(fieldValue))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_DATE",
          line.number,
          "defer_until must be an ISO-8601 date.",
        );
    } else if (field.name === "deleted_at") {
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `deleted_at ${fieldValue}`,
      });
      if (!timestampIsValid(fieldValue))
        diagnostic(
          diagnostics,
          filePath,
          "TASK_TIMESTAMP",
          line.number,
          "deleted_at must be an ISO-8601 date-time with a UTC offset.",
        );
    } else if (field.name === "cleanup_when_unreferenced") {
      formatRoles?.set(line.number, {
        indentation: indentationWidth * 3,
        content: `cleanup_when_unreferenced ${fieldValue}`,
      });
      if (fieldValue !== "true" && fieldValue !== "false")
        diagnostic(
          diagnostics,
          filePath,
          "TASK_BOOLEAN",
          line.number,
          "cleanup_when_unreferenced must be true or false.",
        );
    }
    index = consumedNext;
  }

  if (taskFieldNames && formatRoles) {
    const taskFieldWidth = Math.max(
      0,
      ...[...taskFieldNames.values()].map((name) => name.length),
    );
    for (const [line, name] of taskFieldNames) {
      const role = formatRoles.get(line);
      if (!role) continue;
      const value = role.content.slice(name.length).trimStart();
      formatRoles.set(line, {
        indentation: indentationWidth * 2,
        content: value
          ? `${name}${" ".repeat(taskFieldWidth - name.length + 1)}${value}`
          : name,
        wrapAsValue: true,
      });
    }
  }

  for (const required of ["title", "status", "priority"] as const) {
    if (!values.has(required))
      diagnostic(
        diagnostics,
        filePath,
        "TASK_REQUIRED_FIELD",
        heading.number,
        `Task ${id} requires exactly one ${required} field.`,
      );
  }
  if ((values.get("status") ?? "") === "tombstone" && !deletionReason?.trim()) {
    diagnostic(
      diagnostics,
      filePath,
      "TASK_TOMBSTONE_REASON",
      heading.number,
      `Tombstone ${id} requires a non-empty deletion_reason.`,
    );
  }
  const priority = values.get("priority") ?? "";
  const task: TaskModel = {
    id,
    title: values.get("title") ?? "",
    status: values.get("status") ?? "",
    ...(values.has("superseded_by")
      ? {
          supersededBy: {
            value: values.get("superseded_by")!,
            line: supersededByLine ?? heading.number,
          },
        }
      : {}),
    priority: isTaskPriority(priority) ? priority : "low",
    parent: parents,
    blockedBy,
    ...(blockedByItems.length === 0 ? {} : { blockedByItems }),
    derivesFrom,
    satisfies,
    ...(values.has("work_type") ? { workType: values.get("work_type") } : {}),
    ...(values.has("assignee") ? { assignee: values.get("assignee") } : {}),
    labels,
    ...(values.has("defer_until")
      ? { deferUntil: values.get("defer_until") }
      : {}),
    ...(description !== undefined ? { description } : {}),
    ...(acceptance !== undefined ? { acceptance } : {}),
    comments,
    ...(values.has("deleted_at")
      ? { deletedAt: values.get("deleted_at") }
      : {}),
    ...(deletionReason !== undefined ? { deletionReason } : {}),
    ...(values.has("cleanup_when_unreferenced")
      ? {
          cleanupWhenUnreferenced:
            values.get("cleanup_when_unreferenced") === "true",
        }
      : {}),
    line: heading.number,
  };
  const orderedFields = taskFieldStarts?.map((field, fieldIndex) => {
    const nextIndex = taskFieldStarts[fieldIndex + 1]?.index ?? index;
    return {
      name: field.name,
      startLine: lines[field.index]!.number,
      endLineExclusive: lines[nextIndex]?.number ?? lines.length + 1,
    };
  });
  return {
    task,
    next: index,
    ...(orderedFields === undefined
      ? {}
      : {
          orderedFieldGroup: {
            headingLine: heading.number,
            endLineExclusive: lines[index]?.number ?? lines.length + 1,
            fields: orderedFields,
          },
        }),
  };
}

function internalPhaseTasks(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
  indentationWidth: IndentationWidth = 4,
  includeFormattingProjection = true,
): InternalArtifactResult<PhaseTasksModel> {
  observer?.onLayoutParse?.("phase-tasks");
  const layout = parseLayout(source);
  const sourceWidth = phaseSourceIndentationWidth(layout);
  const diagnostics: WorkflowArtifactDiagnostic[] = layout.syntaxIssues.map(
    (issue) => ({
      code: issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      severity: "error",
      filePath,
      line: issue.line,
      message: issue.message,
    }),
  );
  const lines = layout.lines;
  const legacyWrapMode = hasLegacyWrapMarkers(lines);
  const formatRoles = includeFormattingProjection
    ? new Map<number, FormatRole>()
    : undefined;
  const sourceFields = includeFormattingProjection
    ? ([] as WorkflowArtifactSourceField[])
    : undefined;
  const suppressedLines = includeFormattingProjection
    ? new Set<number>()
    : undefined;
  const orderedFieldGroups = includeFormattingProjection
    ? ([] as OrderedFieldGroup[])
    : undefined;
  const pathMatch = new RegExp(
    `^${escapeRegExp(RECORDS_DIR)}/tasks/([A-Za-z][A-Za-z0-9_-]*)/([A-Za-z][A-Za-z0-9_-]*)\\.task$`,
  ).exec(filePath);
  const epicId = pathMatch?.[1] ?? "";
  const phaseId = pathMatch?.[2] ?? "";
  if (
    !pathMatch ||
    !phaseIdPattern.test(phaseId) ||
    isPrunedDirectory(filePath)
  )
    diagnostic(
      diagnostics,
      filePath,
      "PHASE_PATH",
      1,
      `Expected ${RECORDS_DIR}/tasks/<epic-id>/<phase-id>.task with a P-prefixed phase ID.`,
    );
  const firstIndex = lines.findIndex((line) => !isBlank(line));
  const headerLine = firstIndex >= 0 ? lines[firstIndex]! : undefined;
  const header = headerLine
    ? /^phase\s+(P\d+(?:[A-Za-z]\d*)*)$/.exec(headerLine.content.trim())
    : undefined;
  if (!header || !headerLine)
    diagnostic(
      diagnostics,
      filePath,
      "PHASE_HEADER",
      headerLine?.number ?? 1,
      "Expected `phase <phase-id>` as the first non-blank line.",
    );
  if (headerLine && header) {
    formatRoles?.set(headerLine.number, {
      indentation: 0,
      content: `phase ${header[1]}`,
    });
    if (phaseId && header[1] !== phaseId)
      diagnostic(
        diagnostics,
        filePath,
        "PHASE_ID_PATH_MISMATCH",
        headerLine.number,
        `Phase ID ${header[1]} does not match filename ID ${phaseId}.`,
      );
  }

  let title = "";
  let description: string | undefined;
  const phaseComments: TaskComment[] = [];
  let titleCount = 0;
  let tasksCount = 0;
  let tasksIndentation = 0;
  let tasksIndex = -1;
  let latestRank = 0;
  let index = headerLine ? firstIndex + 1 : 0;
  const rootFieldRanks = new Map([
    ["title", 0],
    ["description", 1],
    ["comment", 2],
    ["tasks", 3],
  ]);
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const field = scalarField(line);
    const rank = field ? rootFieldRanks.get(field.name) : undefined;
    if (!field || rank === undefined) {
      diagnostic(
        diagnostics,
        filePath,
        "PHASE_FIELD",
        line.number,
        `Unrecognized phase field: ${line.content.trim()}.`,
      );
      index += 1;
      continue;
    }
    if (rank < latestRank)
      diagnostic(
        diagnostics,
        filePath,
        "PHASE_FIELD_ORDER",
        line.number,
        `Phase field ${field.name} is out of order; the order is title, description, comments, then tasks.`,
      );
    else latestRank = rank;
    if (field.name === "description" || field.name === "comment") {
      const block = blockText(
        lines,
        index + 1,
        line.indentation.length + sourceWidth,
        legacyWrapMode,
      );
      const lastBlockLine = block.lineNumbers.at(-1);
      sourceFields?.push({
        owner: "phase",
        ownerId: phaseId,
        name: field.name,
        line: line.number,
        span: {
          start: line.span.start,
          end: lastBlockLine
            ? lines[lastBlockLine - 1]!.span.end
            : line.span.end,
        },
      });
      if (field.name === "description") {
        if (description !== undefined)
          diagnostic(
            diagnostics,
            filePath,
            "DUPLICATE_PHASE_FIELD",
            line.number,
            "Phase description appears more than once.",
          );
        if (field.value && block.text.trim())
          diagnostic(
            diagnostics,
            filePath,
            "PHASE_DESCRIPTION_BOTH",
            line.number,
            "Phase description cannot combine inline and multiline text.",
          );
        description = field.value || block.text;
        formatRoles?.set(line.number, {
          indentation: 0,
          content: field.value ? `description ${field.value}` : "description",
        });
      } else {
        if (!timestampIsValid(field.value))
          diagnostic(
            diagnostics,
            filePath,
            "PHASE_COMMENT_TIMESTAMP",
            line.number,
            "Comment timestamp must be an ISO-8601 date-time with a UTC offset.",
          );
        else {
          const earlier = phaseComments.at(-1);
          if (
            earlier &&
            timestampIsValid(earlier.timestamp) &&
            Date.parse(field.value) < Date.parse(earlier.timestamp)
          )
            diagnostic(
              diagnostics,
              filePath,
              "PHASE_COMMENT_ORDER",
              line.number,
              `Phase comments are append-only: ${field.value} is earlier than the comment before it (${earlier.timestamp}).`,
            );
        }
        if (!block.text.trim())
          diagnostic(
            diagnostics,
            filePath,
            "PHASE_COMMENT_EMPTY",
            line.number,
            "A phase comment needs an indented plain-text body.",
          );
        phaseComments.push({
          timestamp: field.value,
          text: block.text,
          line: line.number,
        });
        formatRoles?.set(line.number, {
          indentation: 0,
          content: `comment ${field.value}`,
        });
      }
      markBlockRoles(formatRoles, block, indentationWidth, suppressedLines);
      index = block.next;
      continue;
    }
    if (field.name === "title") {
      titleCount += 1;
      let titleValue = field.value;
      let consumedNext = index + 1;
      if (titleValue) {
        let valueColumn = line.indentation.length + field.name.length;
        while (
          /\s/.test(line.content[valueColumn - line.indentation.length] ?? "")
        )
          valueColumn += 1;
        const folded = foldInlineContinuations(
          lines,
          consumedNext,
          valueColumn,
          titleValue,
          legacyWrapMode,
        );
        titleValue = folded.value;
        while (consumedNext < folded.next) {
          suppressedLines?.add(lines[consumedNext]!.number);
          consumedNext += 1;
        }
      }
      title = titleValue;
      sourceFields?.push({
        owner: "phase",
        ownerId: phaseId,
        name: "title",
        line: line.number,
        ...(sourceValueSpan(line, field.name, field.value) === undefined
          ? {}
          : { valueSpan: sourceValueSpan(line, field.name, field.value) }),
        span: line.span,
      });
      formatRoles?.set(line.number, {
        indentation: 0,
        content: `title ${titleValue}`.trimEnd(),
      });
      if (!titleValue)
        diagnostic(
          diagnostics,
          filePath,
          "PHASE_TITLE",
          line.number,
          "Phase title must not be empty.",
        );
      index = consumedNext;
      continue;
    }
    tasksCount += 1;
    sourceFields?.push({
      owner: "phase",
      ownerId: phaseId,
      name: field.name,
      line: line.number,
      span: line.span,
    });
    tasksIndentation = line.indentation.length;
    tasksIndex = index;
    formatRoles?.set(line.number, { indentation: 0, content: "tasks" });
    if (field.value)
      diagnostic(
        diagnostics,
        filePath,
        "PHASE_TASKS_INLINE",
        line.number,
        "The tasks field contains nested task records.",
      );
    index += 1;
    break;
  }
  if (titleCount !== 1)
    diagnostic(
      diagnostics,
      filePath,
      "PHASE_TITLE_CARDINALITY",
      headerLine?.number ?? 1,
      "Phase file must have exactly one title.",
    );
  if (tasksCount !== 1)
    diagnostic(
      diagnostics,
      filePath,
      "PHASE_TASKS_CARDINALITY",
      headerLine?.number ?? 1,
      "Phase file must have exactly one tasks section.",
    );

  const tasks: TaskModel[] = [];
  const seenIds = new Set<string>();
  if (tasksIndex >= 0) {
    while (index < lines.length) {
      const line = lines[index]!;
      if (isBlank(line)) {
        index += 1;
        continue;
      }
      if (line.indentation.length <= tasksIndentation) {
        diagnostic(
          diagnostics,
          filePath,
          "PHASE_TRAILING_CONTENT",
          line.number,
          `Unexpected content after the tasks section: ${line.content.trim()}.`,
        );
        index += 1;
        continue;
      }
      const taskId = line.content.trim();
      if (!taskIdPattern.test(taskId)) {
        diagnostic(
          diagnostics,
          filePath,
          "TASK_HEADING",
          line.number,
          "Expected a task key such as T1, T1A, or T1A1A2B.",
        );
        index += 1;
        continue;
      }
      const parsed = parseTaskRecord(
        lines,
        index,
        epicId,
        filePath,
        diagnostics,
        formatRoles,
        sourceFields,
        suppressedLines,
        sourceWidth,
        legacyWrapMode,
        indentationWidth,
        includeFormattingProjection,
      );
      if (parsed.orderedFieldGroup)
        orderedFieldGroups?.push(parsed.orderedFieldGroup);
      if (seenIds.has(parsed.task.id))
        diagnostic(
          diagnostics,
          filePath,
          "DUPLICATE_TASK_ID",
          parsed.task.line,
          `Task ID ${parsed.task.id} appears more than once in this phase file.`,
        );
      seenIds.add(parsed.task.id);
      tasks.push(parsed.task);
      index = parsed.next;
    }
  }
  const projection: unknown = {
    kind: "phase-tasks",
    epicId,
    id: phaseId,
    line: headerLine?.number ?? 1,
    filePath,
    title,
    ...(description !== undefined ? { description } : {}),
    ...(phaseComments.length ? { comments: phaseComments } : {}),
    tasks,
  };
  const admitted = decodeWorkflowModelProjection(
    "phase-tasks",
    projection,
    filePath,
    observer?.onSchemaDecode,
  );
  diagnostics.push(...admitted.diagnostics);
  const model = admitted.admitted
    ? admitted.model
    : {
        kind: "phase-tasks" as const,
        epicId,
        id: phaseId,
        line: headerLine?.number ?? 1,
        filePath,
        title: "",
        tasks: [],
      };
  return {
    result: { model, diagnostics },
    layout,
    ...(formatRoles === undefined ? {} : { formatRoles }),
    ...(sourceFields === undefined ? {} : { sourceFields }),
    ...(suppressedLines === undefined ? {} : { suppressedLines }),
    ...(orderedFieldGroups === undefined ? {} : { orderedFieldGroups }),
  };
}

const taskFieldOrder = [
  "title",
  "status",
  "superseded_by",
  "priority",
  "parent",
  "blocked_by",
  "derives_from",
  "satisfies",
  "work_type",
  "assignee",
  "labels",
  "defer_until",
  "description",
  "acceptance",
  "comment",
  "deleted_at",
  "deletion_reason",
  "cleanup_when_unreferenced",
] as const;

function formatArtifactLine(
  parsed: InternalArtifactResult<unknown>,
  line: SourceLine,
): string[] {
  if (isBlank(line)) return [""];
  const role = parsed.formatRoles?.get(line.number);
  if (!role) return wrapArtifactLine(lineContent(line), true);
  if (role.prose) return formatProseLine(role);
  const rendered = `${" ".repeat(role.indentation)}${role.content}`.trimEnd();
  if (role.softWrapToken) return wrapSoftMarkedTokenLine(rendered);
  return wrapArtifactLine(
    rendered,
    role.wrapAsValue ?? true,
    role.continuationIndentation ??
      (role.wrapAsValue === false ? role.indentation : undefined),
    role.softWrapInline ?? false,
  );
}

function formatArtifact(parsed: InternalArtifactResult<unknown>): string {
  if (parsed.result.diagnostics.length)
    throw new WorkflowArtifactFormatError(parsed.result.diagnostics);
  const lines = parsed.layout.lines;
  const suppressedLines = parsed.suppressedLines ?? new Set<number>();
  const groupsByHeading = new Map(
    (parsed.orderedFieldGroups ?? []).map((group) => [
      group.headingLine,
      group,
    ]),
  );
  const outputLines: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    const group = groupsByHeading.get(line.number);
    if (!group) {
      if (!suppressedLines.has(line.number))
        outputLines.push(...formatArtifactLine(parsed, line));
      index += 1;
      continue;
    }

    outputLines.push(...formatArtifactLine(parsed, line));
    const orderedFields = [...group.fields].sort((left, right) => {
      const leftOrder = taskFieldOrder.indexOf(
        left.name as (typeof taskFieldOrder)[number],
      );
      const rightOrder = taskFieldOrder.indexOf(
        right.name as (typeof taskFieldOrder)[number],
      );
      return leftOrder - rightOrder || left.startLine - right.startLine;
    });
    for (const field of orderedFields) {
      for (
        let fieldIndex = field.startLine - 1;
        fieldIndex < field.endLineExclusive - 1;
        fieldIndex += 1
      ) {
        const fieldLine = lines[fieldIndex]!;
        if (!suppressedLines.has(fieldLine.number))
          outputLines.push(...formatArtifactLine(parsed, fieldLine));
      }
    }
    index = group.endLineExclusive - 1;
  }
  const output = outputLines.join("\n");
  return `${output}\n`;
}

function locateWorkflowDiagnostics(
  layout: ParsedLayout,
  diagnostics: readonly WorkflowArtifactDiagnostic[],
): WorkflowArtifactDiagnostic[] {
  const lineByNumber = new Map(layout.lines.map((line) => [line.number, line]));
  return diagnostics.map((diagnostic) => {
    const line = lineByNumber.get(diagnostic.line);
    return line
      ? { ...diagnostic, start: line.span.start, end: line.span.end }
      : diagnostic;
  });
}

function analyzeWorkflowArtifact<T>(
  parsed: InternalArtifactResult<T>,
  observer: WorkflowArtifactCodecObserver | undefined,
  kind: "epic" | "phase-tasks",
): WorkflowArtifactAnalysis<T> {
  const diagnostics = locateWorkflowDiagnostics(
    parsed.layout,
    parsed.result.diagnostics,
  );
  let formatted: string | undefined;
  let formattingAttempted = false;
  return {
    layout: parsed.layout,
    model: parsed.result.model,
    diagnostics,
    get formatted() {
      if (!formattingAttempted) {
        if (diagnostics.length === 0) {
          observer?.onFormat?.(kind);
          formatted = formatArtifact(parsed);
        }
        formattingAttempted = true;
      }
      return formatted;
    },
    ...(parsed.sourceFields === undefined
      ? {}
      : { sourceFields: parsed.sourceFields }),
  };
}

export function analyzeEpicArtifact(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
  options?: FormattingOptions,
): WorkflowArtifactAnalysis<EpicModel> {
  const indentationWidth = resolveIndentationWidth(options);
  return analyzeWorkflowArtifact(
    internalEpicTask(source, filePath, observer, indentationWidth),
    observer,
    "epic",
  );
}

export function parseEpicTask(
  source: string,
  filePath: string,
): WorkflowArtifactResult<EpicModel> {
  return internalEpicTask(source, filePath).result;
}

export function validateEpicTask(
  source: string,
  filePath: string,
): WorkflowArtifactResult<EpicModel> {
  return parseEpicTask(source, filePath);
}

export function formatEpicTask(
  source: string,
  filePath: string,
  options?: FormattingOptions,
): string {
  const analysis = analyzeEpicArtifact(source, filePath, undefined, options);
  if (analysis.diagnostics.length)
    throw new WorkflowArtifactFormatError(analysis.diagnostics);
  return analysis.formatted!;
}

/** Analyze an Epic's `log.task`: its notes, diagnostics and formatted text. */
export function analyzeEpicLogArtifact(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
  options?: FormattingOptions,
): WorkflowArtifactAnalysis<EpicLogModel> {
  const indentationWidth = resolveIndentationWidth(options);
  return analyzeWorkflowArtifact(
    internalEpicLog(source, filePath, observer, indentationWidth),
    observer,
    "epic",
  );
}

/** Parse an Epic's `log.task`. */
export function parseEpicLog(
  source: string,
  filePath: string,
): WorkflowArtifactResult<EpicLogModel> {
  return internalEpicLog(source, filePath).result;
}

/** Format an Epic's `log.task`; throws on diagnostics. */
export function formatEpicLog(
  source: string,
  filePath: string,
  options?: FormattingOptions,
): string {
  const analysis = analyzeEpicLogArtifact(source, filePath, undefined, options);
  if (analysis.diagnostics.length)
    throw new WorkflowArtifactFormatError(analysis.diagnostics);
  return analysis.formatted!;
}

function phaseFormatRoles(
  parsed: InternalArtifactResult<PhaseTasksModel>,
): ReadonlyMap<number, FormatRole> {
  if (!parsed.formatRoles)
    throw new Error("Phase Task formatting projection was not constructed.");
  const model = parsed.result.model;
  const localTaskIds = new Set(model.tasks.map(({ id }) => id));
  const qualifiedLocalTask =
    /@task\.([A-Za-z][A-Za-z0-9_-]*)\.(T\d+(?:[A-Za-z]\d*)*)/g;
  return new Map(
    [...parsed.formatRoles].map(([line, role]) => [
      line,
      {
        ...role,
        content: (() => {
          const group =
            /^(parent|blocked_by)(\s+)(@task\.([A-Za-z][A-Za-z0-9_-]*)\.\{([^{}]*)\})$/.exec(
              role.content,
            );
          if (group && group[4] === model.epicId) {
            const members = group[5]!.split(",").map((member) => member.trim());
            if (!members.some((member) => localTaskIds.has(member)))
              return role.content;
            return `${group[1]}${group[2]}[${members
              .map((member) =>
                localTaskIds.has(member)
                  ? `@${member}`
                  : `@task.${model.epicId}.${member}`,
              )
              .join(", ")}]`;
          }
          return /^(?:parent|blocked_by)\s+\[.*\]$/.test(role.content)
            ? role.content.replace(
                qualifiedLocalTask,
                (reference, epicId: string, taskId: string) =>
                  epicId === model.epicId && localTaskIds.has(taskId)
                    ? `@${taskId}`
                    : reference,
              )
            : role.content;
        })(),
      },
    ]),
  );
}

export function analyzePhaseTasksArtifact(
  source: string,
  filePath: string,
  observer?: WorkflowArtifactCodecObserver,
  options?: FormattingOptions,
): WorkflowArtifactAnalysis<PhaseTasksModel> {
  const indentationWidth = resolveIndentationWidth(options);
  const parsed = internalPhaseTasks(
    source,
    filePath,
    observer,
    indentationWidth,
  );
  return analyzeWorkflowArtifact(
    {
      ...parsed,
      formatRoles: phaseFormatRoles(parsed),
    },
    observer,
    "phase-tasks",
  );
}

export function parsePhaseTasks(
  source: string,
  filePath: string,
): WorkflowArtifactResult<PhaseTasksModel> {
  return internalPhaseTasks(source, filePath, undefined, 4, false).result;
}

export function validatePhaseTasks(
  source: string,
  filePath: string,
): WorkflowArtifactResult<PhaseTasksModel> {
  return parsePhaseTasks(source, filePath);
}

export function formatPhaseTasks(
  source: string,
  filePath: string,
  options?: FormattingOptions,
): string {
  const analysis = analyzePhaseTasksArtifact(
    source,
    filePath,
    undefined,
    options,
  );
  if (analysis.diagnostics.length)
    throw new WorkflowArtifactFormatError(analysis.diagnostics);
  return analysis.formatted!;
}
