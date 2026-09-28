import { WorkflowDocumentAnalysisService } from "./document-analysis.js";

export type WorkflowSemanticTokenSpan =
  import("./document-analysis.js").DocumentSemanticToken;

const helperAnalysisService = new WorkflowDocumentAnalysisService();

/** Adapter retained for fixture tests; editor providers use the shared server service directly. */
export function workflowSemanticTokenSpans(
  source: string,
  artifactPath: string,
): WorkflowSemanticTokenSpan[] {
  return [
    ...helperAnalysisService.analyze({
      uri: `workflow-semantic-token-test:${encodeURIComponent(artifactPath)}`,
      path: artifactPath,
      version: undefined,
      source,
    }).semanticTokens,
  ];
}
