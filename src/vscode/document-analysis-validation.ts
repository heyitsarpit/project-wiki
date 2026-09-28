import { ValidationRegistry } from "langium";
import type { LangiumServices } from "langium/lsp";
import { Range } from "vscode-languageserver";

import type { CodeSpecAstType } from "../language/generated/ast.js";
import { workflowDocumentAnalysisService } from "./document-analysis.js";
import { repositoryDocumentContext } from "./workspace-path.js";

/** Register codec diagnostics as Langium diagnostics from the shared analysis. */
export function createWorkflowDocumentAnalysisValidationRegistry(
  services: LangiumServices,
): ValidationRegistry {
  const registry = new ValidationRegistry(services);
  const analysisService = workflowDocumentAnalysisService(services.shared);

  registry.register<CodeSpecAstType>({
    SpecFile: async (node, accept) => {
      const document = node.$document;
      if (!document) return;
      const context = await repositoryDocumentContext(services, document.uri);
      if (!context) return;
      const analysis = analysisService.analyze({
        uri: document.uri.toString(),
        path: context.path,
        version: document.textDocument.version,
        source: document.textDocument.getText(),
      });
      for (const diagnostic of analysis.diagnostics) {
        accept("error", diagnostic.message, {
          node,
          code: diagnostic.code,
          range: Range.create(
            diagnostic.range.start.line,
            diagnostic.range.start.character,
            diagnostic.range.end.line,
            diagnostic.range.end.character,
          ),
        });
      }
    },
  });
  return registry;
}
