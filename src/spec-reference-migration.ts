import { lstat, readFile } from "node:fs/promises";
import { extname, join } from "node:path";

import {
  checkProposedRepositoryWithSourceSnapshot,
  readCheckedRepositorySnapshot,
  type CheckedRepositorySnapshot,
} from "./checked-repository.js";
import { parseDocument, type SpecDocumentKind } from "./document.js";
import {
  analyzeSpecDocument,
  type SpecArtifactCodecObserver,
  type SpecDocumentAnalysis,
} from "./formatter.js";
import {
  type FileChange,
  type FileChangePreview,
  type FileTransactionOptions,
} from "./file-transaction.js";
import type { RepositoryDiagnostic } from "./repository.js";
import {
  overlayRepositorySourceSnapshot,
  type RepositorySourceSnapshot,
} from "./repository-discovery.js";
import {
  executeRepositoryMutation,
  type RepositoryMutationObserver,
} from "./repository-mutation.js";
import { compareRepositoryText } from "./repository-order.js";
import { applySourceEdits, type SourceEdit } from "./source-edits.js";
import { type SpecLineNode, type SpecModel } from "./spec-model.js";
import {
  containsUnqualifiedStableId,
  parseReferenceArray,
  parseReferenceArrayPrefix,
  type SpecObjectKind,
} from "./spec-references.js";

export interface MigrateSpecReferencesOptions {
  readonly dryRun?: boolean;
  readonly specArtifactCodecObserver?: Pick<
    SpecArtifactCodecObserver,
    "onLayoutParse" | "onSchemaDecode"
  >;
  /** Additional caller-owned state check run at each transaction snapshot boundary. */
  readonly assertReadSnapshot?: () => Promise<void>;
  readonly mutationObserver?: RepositoryMutationObserver;
  readonly transactionOptions?: Pick<FileTransactionOptions, "removeBackup">;
}

export interface SpecReferenceMigrationResult {
  readonly preview: readonly FileChangePreview[];
  readonly diagnostics: readonly RepositoryDiagnostic[];
  readonly written: boolean;
  readonly cleanupWarnings: readonly string[];
}

interface Candidate {
  readonly path: string;
  readonly source: string;
  readonly kind: SpecDocumentKind;
  readonly analysis: SpecDocumentAnalysis;
}

interface FieldValueSpan {
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

class MigrationAdmissionError extends Error {
  constructor(readonly diagnostics: readonly RepositoryDiagnostic[]) {
    super("The migrated repository view is invalid.");
    this.name = "MigrationAdmissionError";
  }
}

async function assertCheckedIndexUnchanged(
  root: string,
  snapshot: ReturnType<typeof readCheckedRepositorySnapshot>,
): Promise<void> {
  const indexState = snapshot?.specIndex;
  if (!indexState) {
    throw new Error("Mutation coordinator received an unchecked index state.");
  }
  const indexPath = join(root, "workflow/spec.index");
  let details;
  try {
    details = await lstat(indexPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      if (indexState.entryType === "missing") return;
      throw new Error("File changed after preflight: workflow/spec.index");
    }
    throw error;
  }
  if (
    indexState.entryType !== "regular" ||
    details.isSymbolicLink() ||
    !details.isFile()
  ) {
    throw new Error("File changed after preflight: workflow/spec.index");
  }
  if ((await readFile(indexPath, "utf8")) !== indexState.actualContents) {
    throw new Error("File changed after preflight: workflow/spec.index");
  }
}

async function validateProposedRepository(
  root: string,
  snapshot: RepositorySourceSnapshot,
  changes: readonly FileChange[],
  previousCheckedSnapshot: CheckedRepositorySnapshot,
): Promise<readonly RepositoryDiagnostic[]> {
  let proposed = snapshot;
  for (const change of changes) {
    if (change.content === null) continue;
    proposed = await overlayRepositorySourceSnapshot(
      root,
      proposed,
      change.path,
      change.content,
    );
  }
  const checked = await checkProposedRepositoryWithSourceSnapshot(
    root,
    proposed,
    previousCheckedSnapshot,
  );
  return checked.result.diagnostics.filter(
    ({ code }) => !code.startsWith("SPEC_INDEX_"),
  );
}

function diagnostic(
  diagnostics: RepositoryDiagnostic[],
  code: string,
  filePath: string,
  line: number,
  message: string,
  start?: number,
  end?: number,
): void {
  diagnostics.push({
    code,
    filePath,
    line,
    message,
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
  });
}

function analyzeMigrationDocument(
  source: string,
  filePath: string,
  kind: SpecDocumentKind,
  observer?: MigrateSpecReferencesOptions["specArtifactCodecObserver"],
): SpecDocumentAnalysis {
  const document = parseDocument(
    source,
    kind,
    observer?.onLayoutParse
      ? () => observer.onLayoutParse?.("spec")
      : undefined,
  );
  const specObserver: SpecArtifactCodecObserver = {
    filePath,
    ...(observer?.onSchemaDecode
      ? { onSchemaDecode: observer.onSchemaDecode }
      : {}),
  };
  return analyzeSpecDocument(document, specObserver);
}

function compareDiagnostics(
  left: RepositoryDiagnostic,
  right: RepositoryDiagnostic,
): number {
  return (
    compareRepositoryText(left.filePath, right.filePath) ||
    left.line - right.line ||
    compareRepositoryText(left.code, right.code)
  );
}

function lineBody(
  node: SpecLineNode,
): { span: { start: number; end: number }; body: string } | undefined {
  return node.contentSpan
    ? { span: node.contentSpan, body: node.content }
    : undefined;
}

function fieldValueSpan(
  node: SpecLineNode,
  fieldName: string,
): FieldValueSpan | undefined {
  const span = node.contentSpan;
  if (!span) return undefined;
  const match = new RegExp(`^(${fieldName}[ \\t]+)(.*?)([ \\t]*)$`).exec(
    node.content,
  );
  if (!match) return undefined;
  const start = span.start + match[1]!.length;
  return { value: match[2]!, start, end: start + match[2]!.length };
}

function wholeLineValueSpan(node: SpecLineNode): FieldValueSpan | undefined {
  const span = node.contentSpan;
  if (!span) return undefined;
  const value = node.content.trim();
  if (!value) return undefined;
  const offset = node.content.indexOf(value);
  const start = span.start + offset;
  return { value, start, end: start + value.length };
}

function replaceLinePart(
  node: SpecLineNode,
  startInBody: number,
  endInBody: number,
  replacement: string,
): SourceEdit | undefined {
  const span = node.contentSpan;
  if (!span) return undefined;
  return {
    start: span.start + startInBody,
    end: span.start + endInBody,
    replacement,
  };
}

function objectKind(id: string): SpecObjectKind | undefined {
  return /^(FB|RK|ST|R|Q|I|A|T)\d+\b/.exec(id)?.[1] as
    | SpecObjectKind
    | undefined;
}

function localTarget(
  model: SpecModel,
  id: string,
  expected: readonly SpecObjectKind[],
  filePath: string,
  line: number,
  field: string,
  diagnostics: RepositoryDiagnostic[],
): string | undefined {
  const kind = objectKind(id);
  if (!kind || !expected.includes(kind)) return undefined;
  const count = model.declarations.filter(
    (declaration) => declaration.kind === kind && declaration.id === id,
  ).length;
  if (count === 0) {
    diagnostic(
      diagnostics,
      "MIGRATION_UNRESOLVED_REFERENCE",
      filePath,
      line,
      `${field} refers to undeclared local ${id}.`,
    );
    return undefined;
  }
  if (count > 1) {
    diagnostic(
      diagnostics,
      "MIGRATION_AMBIGUOUS_REFERENCE",
      filePath,
      line,
      `${field} refers to duplicated local ${id}.`,
    );
    return undefined;
  }
  return `@${id}`;
}

function referenceArray(
  model: SpecModel,
  rawValue: string,
  expected: readonly SpecObjectKind[],
  filePath: string,
  line: number,
  field: string,
  diagnostics: RepositoryDiagnostic[],
  allowSuffix = false,
): string | undefined {
  const context = { artifactKind: "spec" as const, artifactId: model.name };
  const parsed = allowSuffix
    ? parseReferenceArrayPrefix(rawValue, context)
    : undefined;
  const references =
    parsed?.references ??
    (allowSuffix ? undefined : parseReferenceArray(rawValue, context));
  if (references) {
    for (const reference of references) {
      if (
        reference.artifactKind !== "spec" ||
        reference.artifactId !== model.name ||
        !reference.specObjectKind ||
        !expected.includes(reference.specObjectKind)
      ) {
        diagnostic(
          diagnostics,
          "MIGRATION_AMBIGUOUS_REFERENCE",
          filePath,
          line,
          `${field} contains a qualified reference that is not a local ${expected.join(" or ")} reference.`,
        );
        return undefined;
      }
    }
    if (parsed && containsUnqualifiedStableId(parsed.suffix)) {
      diagnostic(
        diagnostics,
        "MIGRATION_AMBIGUOUS_REFERENCE",
        filePath,
        line,
        `${field} suffix contains an unqualified object ID.`,
      );
      return undefined;
    }
    const canonicalArray = `[${references.map(({ objectId }) => `@${objectId}`).join(", ")}]`;
    return parsed
      ? `${canonicalArray}${parsed.suffix ? `, ${parsed.suffix}` : ""}`
      : canonicalArray;
  }

  const ids = rawValue
    .trim()
    .split(/[ \t]+/)
    .filter(Boolean);
  if (
    !ids.length ||
    ids.some(
      (id) =>
        objectKind(id) === undefined || !expected.includes(objectKind(id)!),
    )
  ) {
    if (containsUnqualifiedStableId(rawValue) || rawValue.includes("@")) {
      diagnostic(
        diagnostics,
        "MIGRATION_AMBIGUOUS_REFERENCE",
        filePath,
        line,
        `${field} is not an unambiguous local ${expected.join(" or ")} reference list.`,
      );
    } else {
      diagnostic(
        diagnostics,
        "MIGRATION_AMBIGUOUS_REFERENCE",
        filePath,
        line,
        `${field} must contain only local reference IDs or an existing qualified reference array.`,
      );
    }
    return undefined;
  }

  const targets: string[] = [];
  for (const id of ids) {
    const target = localTarget(
      model,
      id,
      expected,
      filePath,
      line,
      field,
      diagnostics,
    );
    if (!target) return undefined;
    targets.push(target);
  }

  return `[${targets.join(", ")}]`;
}

function migrateField(
  node: SpecLineNode,
  model: SpecModel,
  filePath: string,
  field: string,
  expected: readonly SpecObjectKind[],
  edits: SourceEdit[],
  diagnostics: RepositoryDiagnostic[],
  allowSuffix = false,
): void {
  if (allowSuffix) {
    migrateEnforcedBy(node, model, filePath, edits, diagnostics);
    return;
  }
  const spans: { readonly span: FieldValueSpan; readonly line: number }[] = [];
  const fieldSpan = fieldValueSpan(node, field);
  if (fieldSpan?.value) spans.push({ span: fieldSpan, line: node.line });
  for (const child of node.children) {
    const childSpan = wholeLineValueSpan(child);
    if (childSpan) spans.push({ span: childSpan, line: child.line });
  }
  for (const { span, line } of spans) {
    const migrated = referenceArray(
      model,
      span.value,
      expected,
      filePath,
      line,
      field,
      diagnostics,
    );
    if (migrated !== undefined && migrated !== span.value) {
      edits.push({ start: span.start, end: span.end, replacement: migrated });
    }
  }
}

function migrateEnforcedBy(
  node: SpecLineNode,
  model: SpecModel,
  filePath: string,
  edits: SourceEdit[],
  diagnostics: RepositoryDiagnostic[],
): void {
  const values: { readonly span: FieldValueSpan; readonly line: number }[] = [];
  const fieldSpan = fieldValueSpan(node, "enforced_by");
  if (fieldSpan?.value) values.push({ span: fieldSpan, line: node.line });
  for (const child of node.children) {
    const childSpan = wholeLineValueSpan(child);
    if (childSpan) values.push({ span: childSpan, line: child.line });
  }
  if (!values.length) {
    diagnostic(
      diagnostics,
      "MIGRATION_AMBIGUOUS_REFERENCE",
      filePath,
      node.line,
      "enforced_by must contain a mechanism or a non-empty invariant reference array.",
    );
    return;
  }
  for (const { span, line } of values) {
    const replacement = migrateEnforcedByValue(
      span.value,
      model,
      filePath,
      line,
      diagnostics,
    );
    if (replacement !== undefined && replacement !== span.value) {
      edits.push({ start: span.start, end: span.end, replacement });
    }
  }
}

function migrateEnforcedByValue(
  value: string,
  model: SpecModel,
  filePath: string,
  line: number,
  diagnostics: RepositoryDiagnostic[],
): string | undefined {
  const qualified = parseReferenceArrayPrefix(value, {
    artifactKind: "spec",
    artifactId: model.name,
  });
  if (qualified) {
    return referenceArray(
      model,
      value,
      ["I"],
      filePath,
      line,
      "enforced_by",
      diagnostics,
      true,
    );
  }

  const directIds = /^I\d+(?:[ \t]+I\d+)*$/.exec(value)?.[0];
  const commaSuffix = /^(I\d+(?:[ \t]+I\d+)*)([ \t]*,[ \t]*)(.*)$/.exec(value);
  const conjunctionSuffix = /^(I\d+(?:[ \t]+I\d+)*)([ \t]+)(and\b.*)$/i.exec(
    value,
  );
  const ids = directIds ?? commaSuffix?.[1] ?? conjunctionSuffix?.[1];
  if (ids) {
    const refs = referenceArray(
      model,
      ids,
      ["I"],
      filePath,
      line,
      "enforced_by",
      diagnostics,
    );
    if (!refs) return undefined;
    const suffix = commaSuffix
      ? `${commaSuffix[2]}${commaSuffix[3]}`
      : conjunctionSuffix
        ? `, ${conjunctionSuffix[3]}`
        : "";
    if (containsUnqualifiedStableId(suffix)) {
      diagnostic(
        diagnostics,
        "MIGRATION_AMBIGUOUS_REFERENCE",
        filePath,
        line,
        "enforced_by prose suffix contains an unqualified object ID.",
      );
      return undefined;
    }
    return `${refs}${suffix}`;
  }

  if (!value.startsWith("[") && !containsUnqualifiedStableId(value))
    return value;
  diagnostic(
    diagnostics,
    "MIGRATION_AMBIGUOUS_REFERENCE",
    filePath,
    line,
    "enforced_by contains an object ID outside an unambiguous leading invariant list.",
  );
  return undefined;
}

function migrateLocalReferences(
  candidate: Candidate,
  diagnostics: RepositoryDiagnostic[],
): SourceEdit[] {
  const { path: filePath } = candidate;
  const { document, model } = candidate.analysis;
  const edits: SourceEdit[] = [];
  const requirements = model.sections.find(
    (section) => section.kind === "requirements",
  );
  for (const requirement of requirements?.entries ?? []) {
    for (const field of requirement.children.filter((child) =>
      /^supersedes(?:\s|$)/.test(child.content),
    )) {
      migrateField(
        field,
        model,
        filePath,
        "supersedes",
        ["R"],
        edits,
        diagnostics,
      );
    }
  }

  for (const root of model.roots.filter(
    (root) =>
      /^owner\s+/.test(root.content) || root.content.trim() === "invariants",
  )) {
    const groups =
      root.content.trim() === "invariants"
        ? [root]
        : root.children.filter(
            (child) => child.content.trim() === "invariants",
          );
    for (const group of groups) {
      for (const invariant of group.children) {
        const line = lineBody(invariant);
        const declaration = line && /^I\d+\b[ \t]*/.exec(line.body);
        if (!line || !declaration) continue;
        const invariantText = line.body.slice(declaration[0].length);
        const citation = /\[([^\]]*)\]([ \t]*)$/.exec(invariantText);
        if (!citation) {
          if (
            invariantText.includes("[") ||
            invariantText.includes("]") ||
            containsUnqualifiedStableId(invariantText)
          ) {
            diagnostic(
              diagnostics,
              "MIGRATION_AMBIGUOUS_REFERENCE",
              filePath,
              invariant.line,
              "Invariant contains an unterminated citation or an unqualified object ID.",
            );
          }
          continue;
        }
        const citationStart = invariantText.length - citation[0].length;
        const precedingText = invariantText.slice(0, citationStart);
        if (
          precedingText.includes("[") ||
          precedingText.includes("]") ||
          containsUnqualifiedStableId(precedingText)
        ) {
          diagnostic(
            diagnostics,
            "MIGRATION_AMBIGUOUS_REFERENCE",
            filePath,
            invariant.line,
            "Invariant contains multiple citation groups or an unqualified ID outside its citation.",
          );
          continue;
        }
        const rawArray = `[${citation[1]}]`;
        const parsed = parseReferenceArray(rawArray, {
          artifactKind: "spec",
          artifactId: model.name,
        });
        let replacement: string | undefined;
        if (parsed) {
          if (parsed.length === 0) {
            diagnostic(
              diagnostics,
              "MIGRATION_AMBIGUOUS_REFERENCE",
              filePath,
              invariant.line,
              "Invariant citation must contain at least one local requirement reference.",
            );
            continue;
          }
          replacement = `[${parsed.map(({ objectId }) => `@${objectId}`).join(", ")}]`;
          for (const reference of parsed) {
            if (
              reference.artifactKind !== "spec" ||
              reference.artifactId !== model.name ||
              reference.specObjectKind !== "R"
            ) {
              diagnostic(
                diagnostics,
                "MIGRATION_AMBIGUOUS_REFERENCE",
                filePath,
                invariant.line,
                "Invariant citation must target local requirements.",
              );
              replacement = undefined;
              break;
            }
          }
        } else if (/^R\d+(?:[ \t]+R\d+)*$/.test(citation[1]!)) {
          replacement = referenceArray(
            model,
            citation[1]!,
            ["R"],
            filePath,
            invariant.line,
            "invariant citation",
            diagnostics,
          );
        } else {
          diagnostic(
            diagnostics,
            "MIGRATION_AMBIGUOUS_REFERENCE",
            filePath,
            invariant.line,
            "Trailing invariant brackets are not an unambiguous local requirement citation.",
          );
        }
        if (replacement && replacement !== rawArray) {
          const start = line.body.indexOf(citation[0]);
          const edit = replaceLinePart(
            invariant,
            start,
            start + rawArray.length,
            replacement,
          );
          if (edit) edits.push(edit);
        }
      }
    }
  }

  const coverage = model.sections.find(
    (section) => section.kind === "coverage",
  );
  for (const row of coverage?.entries ?? []) {
    const line = lineBody(row);
    if (!line) continue;
    const heading = /^(R\d+)(?=$|[ \t])/.exec(line.body);
    if (heading) {
      const replacement = localTarget(
        model,
        heading[1]!,
        ["R"],
        filePath,
        row.line,
        "coverage",
        diagnostics,
      );
      if (replacement) {
        const edit = replaceLinePart(row, 0, heading[1]!.length, replacement);
        if (edit) edits.push(edit);
      }
    }
    for (const field of row.children) {
      if (/^enforced_by(?:\s|$)/.test(field.content)) {
        migrateField(
          field,
          model,
          filePath,
          "enforced_by",
          ["I"],
          edits,
          diagnostics,
          true,
        );
      } else if (/^proven_by(?:\s|$)/.test(field.content)) {
        migrateField(
          field,
          model,
          filePath,
          "proven_by",
          ["T"],
          edits,
          diagnostics,
        );
      } else if (/^open_by(?:\s|$)/.test(field.content)) {
        migrateField(
          field,
          model,
          filePath,
          "open_by",
          ["Q", "FB", "RK"],
          edits,
          diagnostics,
        );
      }
    }
  }

  for (const root of model.roots) {
    const name = /^([A-Za-z][A-Za-z0-9_-]*)(?:\s|$)/.exec(root.content)?.[1];
    if (name === "implements" || name === "depends") {
      diagnostic(
        diagnostics,
        "MIGRATION_AMBIGUOUS_FIELD",
        filePath,
        root.line,
        `${name} has no settled mapping in the upgraded spec schema.`,
      );
    }
  }

  for (const issue of document.documentIssues) {
    diagnostic(diagnostics, issue.code, filePath, issue.line, issue.message);
  }
  for (const issue of document.layout.syntaxIssues) {
    diagnostic(
      diagnostics,
      issue.kind === "lexer" ? "SYNTAX_LEXER" : "SYNTAX_PARSER",
      filePath,
      issue.line,
      issue.message,
    );
  }

  return edits;
}

function preview(changes: readonly FileChange[]): FileChangePreview[] {
  return changes.map((change) => ({
    path: change.path,
    action: "update",
    before: change.expected,
    after: change.content,
  }));
}

/** Upgrade unambiguous legacy local .spec references across a repository atomically. */
async function migrateSpecReferencesUnlocked(
  rootDirectory: string,
  options: MigrateSpecReferencesOptions = {},
): Promise<SpecReferenceMigrationResult> {
  let proposedChanges: FileChange[] = [];
  try {
    return await executeRepositoryMutation(
      rootDirectory,
      async (context) => {
        const { root, sourceSnapshot } = context;
        const candidates: Candidate[] = [];
        for (const file of sourceSnapshot.files) {
          const extension = extname(file.path);
          if (extension !== ".spec" && extension !== ".md") continue;
          const source = sourceSnapshot.contents.get(file.path)!;
          const kind: SpecDocumentKind =
            extension === ".spec" ? "spec" : "markdown";
          if (kind === "markdown" && !/^```spec[ \t]*$/m.test(source)) continue;
          const analysis = analyzeMigrationDocument(
            source,
            file.path,
            kind,
            options.specArtifactCodecObserver,
          );
          candidates.push({ path: file.path, source, kind, analysis });
        }

        const diagnostics: RepositoryDiagnostic[] = [];
        const firstPathById = new Map<string, string>();
        for (const candidate of candidates) {
          if (!candidate.analysis.model.name) {
            diagnostic(
              diagnostics,
              "MIGRATION_MISSING_SPEC_ID",
              candidate.path,
              1,
              "Cannot qualify local references without one valid source spec ID.",
            );
            continue;
          }
          const existingPath = firstPathById.get(candidate.analysis.model.name);
          if (existingPath) {
            diagnostic(
              diagnostics,
              "MIGRATION_DUPLICATE_SPEC_ID",
              candidate.path,
              1,
              `Spec ID ${candidate.analysis.model.name} is already declared in ${existingPath}.`,
            );
          } else {
            firstPathById.set(candidate.analysis.model.name, candidate.path);
          }
        }

        const changes: FileChange[] = [];
        for (const candidate of candidates) {
          const edits = migrateLocalReferences(candidate, diagnostics);
          const content =
            edits.length > 0
              ? applySourceEdits(candidate.source, edits)
              : candidate.source;
          const analysis =
            content === candidate.source
              ? candidate.analysis
              : analyzeMigrationDocument(
                  content,
                  candidate.path,
                  candidate.kind,
                  options.specArtifactCodecObserver,
                );
          for (const issue of analysis.diagnostics) {
            diagnostic(
              diagnostics,
              issue.code,
              candidate.path,
              issue.line,
              issue.message,
              issue.start,
              issue.end,
            );
          }
          if (content !== candidate.source) {
            changes.push({
              path: candidate.path,
              expected: candidate.source,
              content,
            });
          }
        }

        const uniqueDiagnostics = [
          ...new Map(
            diagnostics.map((issue) => [
              JSON.stringify([
                issue.code,
                issue.filePath,
                issue.line,
                issue.message,
                issue.start,
                issue.end,
              ]),
              issue,
            ]),
          ).values(),
        ];
        uniqueDiagnostics.sort(compareDiagnostics);
        proposedChanges = changes;
        const checkedData = readCheckedRepositorySnapshot(
          context.checkedSnapshot,
        );
        if (!checkedData) {
          throw new Error(
            "Mutation coordinator received an unchecked snapshot.",
          );
        }

        return {
          changes: uniqueDiagnostics.length === 0 ? changes : [],
          dryRun: options.dryRun,
          transactionOptions: options.transactionOptions,
          assertReadSnapshot: async () => {
            await options.assertReadSnapshot?.();
            await assertCheckedIndexUnchanged(root, checkedData);
          },
          validate: async (_context, proposed) => {
            if (uniqueDiagnostics.length > 0) return;
            const proposedDiagnostics = await validateProposedRepository(
              root,
              sourceSnapshot,
              proposed,
              context.checkedSnapshot,
            );
            const priorDiagnostics = new Set(
              context.checkedSnapshot.result.diagnostics
                .filter(({ code }) => !code.startsWith("SPEC_INDEX_"))
                .map((issue) =>
                  JSON.stringify([
                    issue.code,
                    issue.filePath,
                    issue.line,
                    issue.message,
                    issue.start,
                    issue.end,
                  ]),
                ),
            );
            const introducedDiagnostics = proposedDiagnostics.filter(
              (issue) =>
                !priorDiagnostics.has(
                  JSON.stringify([
                    issue.code,
                    issue.filePath,
                    issue.line,
                    issue.message,
                    issue.start,
                    issue.end,
                  ]),
                ),
            );
            if (introducedDiagnostics.length > 0) {
              throw new MigrationAdmissionError(introducedDiagnostics);
            }
          },
          postcondition: async (_context, transaction, committedChanges) => {
            const shouldWrite =
              uniqueDiagnostics.length === 0 &&
              !options.dryRun &&
              committedChanges.length > 0;
            if (transaction.written !== shouldWrite) {
              throw new Error(
                "Migration postcondition did not match its proposal.",
              );
            }
            return {
              preview:
                uniqueDiagnostics.length > 0
                  ? preview(changes)
                  : transaction.preview,
              diagnostics: uniqueDiagnostics,
              written: transaction.written,
              cleanupWarnings: transaction.cleanupWarnings,
            };
          },
        };
      },
      { observer: options.mutationObserver },
    );
  } catch (error) {
    if (error instanceof MigrationAdmissionError) {
      return {
        preview: preview(proposedChanges),
        diagnostics: error.diagnostics,
        written: false,
        cleanupWarnings: [],
      };
    }
    throw error;
  }
}

export function migrateSpecReferences(
  rootDirectory: string,
  options: MigrateSpecReferencesOptions = {},
): Promise<SpecReferenceMigrationResult> {
  return migrateSpecReferencesUnlocked(rootDirectory, options);
}
