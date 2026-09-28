import { extname, basename } from "node:path";

import { parseDocument, validateDocument } from "../document.js";
import { parseLayout } from "../parser.js";
import {
  parseEpicTask,
  parsePhaseTasks,
  parsePlan,
  type EpicModel,
  type PhaseTasksModel,
  type PlanModel,
} from "../workflow-artifacts.js";
import { qualifiedReferenceTokens } from "./reference-tokens.js";

export interface WorkflowSemanticTokenSpan {
  /** Zero-based LSP line number. */
  readonly line: number;
  readonly character: number;
  readonly length: number;
  readonly type: "type" | "variable";
  readonly modifier: "declaration" | "readonly";
}

interface Declaration {
  readonly id: string;
  readonly line: number;
}

function workflowDeclarations(
  source: string,
  artifactPath: string,
): Declaration[] {
  const extension = extname(artifactPath);
  if (extension === ".spec") {
    const model = validateDocument(parseDocument(source, "spec")).model;
    const header = parseLayout(source).lines.find(
      (line) => line.content.trim() === `spec ${model.name}`,
    );
    return [
      ...(header ? [{ id: model.name, line: header.number }] : []),
      ...model.declarations.map(({ id, line }) => ({ id, line })),
    ];
  }

  if (extension === ".plan") {
    const { model } = parsePlan(source, artifactPath);
    return planDeclarations(model);
  }

  if (extension === ".task") {
    return basename(artifactPath) === "epic.task"
      ? epicDeclarations(parseEpicTask(source, artifactPath).model)
      : phaseDeclarations(parsePhaseTasks(source, artifactPath).model);
  }

  return [];
}

function planDeclarations(model: PlanModel): Declaration[] {
  return [
    { id: model.id, line: model.line },
    ...model.outcomes,
    ...model.decisions,
    ...model.constraints,
    ...model.questions,
  ].map(({ id, line }) => ({ id, line }));
}

function epicDeclarations(model: EpicModel): Declaration[] {
  return [{ id: model.id, line: model.line }];
}

function phaseDeclarations(model: PhaseTasksModel): Declaration[] {
  return [
    { id: model.id, line: model.line },
    ...model.tasks.map(({ id, line }) => ({ id, line })),
  ];
}

/**
 * Produces semantic token spans from the existing artifact models and Langium-backed layout.
 * Theme colors remain the editor's choice; TextMate supplies the complementary lexical scopes.
 */
export function workflowSemanticTokenSpans(
  source: string,
  artifactPath: string,
): WorkflowSemanticTokenSpan[] {
  const layout = parseLayout(source);
  const spans: WorkflowSemanticTokenSpan[] = [];

  for (const declaration of workflowDeclarations(source, artifactPath)) {
    const line = layout.lines[declaration.line - 1];
    const identifierStart = line?.content.indexOf(declaration.id) ?? -1;
    if (!line || identifierStart < 0 || declaration.id.length === 0) continue;
    spans.push({
      line: declaration.line - 1,
      character: line.indentation.length + identifierStart,
      length: declaration.id.length,
      type: "type",
      modifier: "declaration",
    });
  }

  for (const token of qualifiedReferenceTokens(layout)) {
    spans.push({
      line: token.line - 1,
      character: token.startCharacter,
      length: token.endCharacter - token.startCharacter,
      type: "variable",
      modifier: "readonly",
    });
  }

  return spans.sort(
    (left, right) => left.line - right.line || left.character - right.character,
  );
}
