import {
  WorkflowDefinitionProvider,
  WorkflowSemanticTokenProvider,
} from "./lsp-providers.js";

export const CodeSpecLSPModule = {
  lsp: {
    DefinitionProvider: (
      services: ConstructorParameters<typeof WorkflowDefinitionProvider>[0],
    ) => new WorkflowDefinitionProvider(services),
    SemanticTokenProvider: (
      services: ConstructorParameters<typeof WorkflowSemanticTokenProvider>[0],
    ) => new WorkflowSemanticTokenProvider(services),
  },
};
