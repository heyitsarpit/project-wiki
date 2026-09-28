import {
  WorkflowDefinitionProvider,
  WorkflowHoverProvider,
  WorkflowSemanticTokenProvider,
} from "./lsp-providers.js";
import { createWorkflowDocumentAnalysisValidationRegistry } from "./document-analysis-validation.js";

export const CodeSpecLSPModule = {
  validation: {
    ValidationRegistry: createWorkflowDocumentAnalysisValidationRegistry,
  },
  lsp: {
    HoverProvider: (
      services: ConstructorParameters<typeof WorkflowHoverProvider>[0],
    ) => new WorkflowHoverProvider(services),
    DefinitionProvider: (
      services: ConstructorParameters<typeof WorkflowDefinitionProvider>[0],
    ) => new WorkflowDefinitionProvider(services),
    SemanticTokenProvider: (
      services: ConstructorParameters<typeof WorkflowSemanticTokenProvider>[0],
    ) => new WorkflowSemanticTokenProvider(services),
  },
};
