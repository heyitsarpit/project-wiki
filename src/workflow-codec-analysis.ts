import { extname } from "node:path";

import { analyzeSpecArtifact } from "./formatter.js";
import { parseLayout, type ParsedLayout } from "./parser.js";
import { analyzeLogFile } from "./workflow-log-file.js";
import type { SpecModel } from "./spec-model.js";
import type { Diagnostic as SpecDiagnostic } from "./validator.js";
import {
  analyzeEpicArtifact,
  analyzeEpicLogArtifact,
  analyzePhaseTasksArtifact,
  analyzePlanArtifact,
  workflowTaskFileKind,
  type WorkflowArtifactDiagnostic,
  type WorkflowArtifactSourceField,
} from "./workflow-artifacts.js";
import type {
  EpicLogModel,
  EpicModel,
  PhaseTasksModel,
  PlanModel,
} from "./workflow-schema.js";

export interface WorkflowArtifactCodecObserver {
  readonly onLayoutParse?: (
    kind: "spec" | "plan" | "epic" | "phase-tasks",
  ) => void;
  readonly onSchemaDecode?: (
    kind: "spec" | "plan" | "epic" | "phase-tasks",
  ) => void;
  readonly onFormat?: (kind: "spec" | "plan" | "epic" | "phase-tasks") => void;
}

export type WorkflowArtifactModel =
  | SpecModel
  | PlanModel
  | EpicModel
  | EpicLogModel
  | PhaseTasksModel;

export interface WorkflowArtifactCodecAnalysis {
  readonly artifactKind: "spec" | "plan" | "epic" | "epic-log" | "phase-tasks";
  readonly path: string;
  readonly model: WorkflowArtifactModel;
  readonly layout: ParsedLayout;
  readonly diagnostics: readonly (
    | SpecDiagnostic
    | WorkflowArtifactDiagnostic
  )[];
  readonly sourceFields?: readonly WorkflowArtifactSourceField[];
}

interface CachedArtifactAnalysis {
  readonly path: string;
  readonly source: string;
  readonly analysis: WorkflowArtifactCodecAnalysis;
}

// Discovery may consume a projection made by editor analysis, but discovery's own projections
// are never inserted here. That keeps generic repository scans observable and prevents this
// editor optimization from changing discovery's codec contract.
const recentAnalyses = new Map<string, CachedArtifactAnalysis>();
const maximumRecentAnalyses = 128;

function cachedAnalysis(
  cacheKey: string,
  path: string,
  source: string,
): WorkflowArtifactCodecAnalysis | undefined {
  const cached = recentAnalyses.get(cacheKey);
  if (!cached || cached.path !== path || cached.source !== source)
    return undefined;
  recentAnalyses.delete(cacheKey);
  recentAnalyses.set(cacheKey, cached);
  return cached.analysis;
}

function decodeArtifact(
  path: string,
  source: string,
  observer?: WorkflowArtifactCodecObserver,
): WorkflowArtifactCodecAnalysis {
  const extension = extname(path);
  if (extension === ".spec") {
    const result = analyzeSpecArtifact(source, {
      filePath: path,
      onLayoutParse: () => observer?.onLayoutParse?.("spec"),
      onSchemaDecode: () => observer?.onSchemaDecode?.("spec"),
      onFormat: () => observer?.onFormat?.("spec"),
    });
    return {
      artifactKind: "spec",
      path,
      model: result.model,
      layout: result.layout,
      diagnostics: result.diagnostics,
    };
  }
  if (extension === ".plan") {
    const result = analyzePlanArtifact(source, path, observer);
    return {
      artifactKind: "plan",
      path,
      model: result.model,
      layout: result.layout,
      diagnostics: result.diagnostics,
      ...(result.sourceFields === undefined
        ? {}
        : { sourceFields: result.sourceFields }),
    };
  }
  if (extension === ".task" && workflowTaskFileKind(path) === "epic") {
    const result = analyzeEpicArtifact(source, path, observer);
    return {
      artifactKind: "epic",
      path,
      model: result.model,
      layout: result.layout,
      diagnostics: result.diagnostics,
      ...(result.sourceFields === undefined
        ? {}
        : { sourceFields: result.sourceFields }),
    };
  }
  if (extension === ".log") {
    const result = analyzeLogFile(source, path);
    return {
      artifactKind: "epic-log",
      path,
      model: result.model,
      layout: parseLayout(source),
      diagnostics: result.diagnostics,
    };
  }
  if (extension === ".task" && workflowTaskFileKind(path) === "epic-log") {
    const result = analyzeEpicLogArtifact(source, path, observer);
    return {
      artifactKind: "epic-log",
      path,
      model: result.model,
      layout: result.layout,
      diagnostics: result.diagnostics,
      ...(result.sourceFields === undefined
        ? {}
        : { sourceFields: result.sourceFields }),
    };
  }
  if (extension === ".task") {
    const result = analyzePhaseTasksArtifact(source, path, observer);
    return {
      artifactKind: "phase-tasks",
      path,
      model: result.model,
      layout: result.layout,
      diagnostics: result.diagnostics,
      ...(result.sourceFields === undefined
        ? {}
        : { sourceFields: result.sourceFields }),
    };
  }
  throw new Error(`Unsupported workflow document path: ${path}`);
}

/**
 * Codec-owned projection for one URI, repository path, and exact source.
 * The projection is version-independent because the codecs depend on source bytes;
 * DocumentAnalysisService still creates a new versioned editor wrapper on a version bump.
 */
export function analyzeWorkflowDocumentArtifact(
  path: string,
  source: string,
  observer?: WorkflowArtifactCodecObserver,
  cacheKey = path,
): WorkflowArtifactCodecAnalysis {
  const cached = cachedAnalysis(cacheKey, path, source);
  if (cached) return cached;
  const analysis = decodeArtifact(path, source, observer);
  recentAnalyses.delete(cacheKey);
  recentAnalyses.set(cacheKey, { path, source, analysis });
  while (recentAnalyses.size > maximumRecentAnalyses) {
    const oldest = recentAnalyses.keys().next().value;
    if (oldest === undefined) break;
    recentAnalyses.delete(oldest);
  }
  return analysis;
}

/** Reuse an exact editor projection during discovery, or decode normally. */
export function analyzeWorkflowArtifactForDiscovery(
  path: string,
  source: string,
  observer?: WorkflowArtifactCodecObserver,
  cacheKey = path,
): WorkflowArtifactCodecAnalysis {
  return (
    cachedAnalysis(cacheKey, path, source) ??
    decodeArtifact(path, source, observer)
  );
}
