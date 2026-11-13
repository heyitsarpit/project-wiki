import { RECORDS_DIR } from "../records-dir.js";
import path from "node:path";

import type { LangiumDocument } from "langium";
import type { Formatter, LangiumServices } from "langium/lsp";
import {
  Range,
  TextEdit,
  type DocumentFormattingParams,
  type DocumentOnTypeFormattingOptions,
  type DocumentOnTypeFormattingParams,
  type DocumentRangeFormattingParams,
} from "vscode-languageserver";

import { formatSpec } from "../formatter.js";
import type { FormattingOptions } from "../formatting-options.js";
import {
  formatEpicLog,
  formatEpicTask,
  formatPhaseTasks,
  formatPlan,
  workflowTaskFileKind,
} from "../workflow-artifacts.js";
import {
  WorkflowDefinitionProvider,
  WorkflowHoverProvider,
  WorkflowSemanticTokenProvider,
} from "./lsp-providers.js";
import { createWorkflowDocumentAnalysisValidationRegistry } from "./document-analysis-validation.js";
import { repositoryDocumentContext } from "./workspace-path.js";

class WorkflowFormatter implements Formatter {
  constructor(private readonly services: LangiumServices) {}

  async formatDocument(
    document: LangiumDocument,
    params: DocumentFormattingParams,
  ): Promise<TextEdit[]> {
    const source = document.textDocument.getText();
    const formattingOptions: FormattingOptions = {
      indentationWidth: params.options.tabSize === 2 ? 2 : 4,
    };
    const extension = path.extname(document.uri.fsPath).toLowerCase();
    let formatted: string | undefined;

    if (extension === ".spec") {
      formatted = formatSpec(source, undefined, formattingOptions);
    } else if (extension === ".plan" || extension === ".task") {
      const context = await repositoryDocumentContext(
        this.services,
        document.uri,
      );
      if (!context) return [];
      const segments = context.path.split("/");

      if (
        extension === ".plan" &&
        segments[0] === RECORDS_DIR &&
        segments[1] === "plans"
      ) {
        formatted = formatPlan(source, context.path, formattingOptions);
      } else if (
        extension === ".task" &&
        segments[0] === RECORDS_DIR &&
        segments[1] === "tasks"
      ) {
        formatted =
          workflowTaskFileKind(context.path) === "epic"
            ? formatEpicTask(source, context.path, formattingOptions)
            : workflowTaskFileKind(context.path) === "epic-log"
              ? formatEpicLog(source, context.path, formattingOptions)
              : formatPhaseTasks(source, context.path, formattingOptions);
      }
    }

    if (formatted === undefined || formatted === source) return [];
    if (source.includes("\r\n")) formatted = formatted.replace(/\n/g, "\r\n");
    return [
      TextEdit.replace(
        Range.create(
          document.textDocument.positionAt(0),
          document.textDocument.positionAt(source.length),
        ),
        formatted,
      ),
    ];
  }

  formatDocumentRange(
    _document: LangiumDocument,
    _params: DocumentRangeFormattingParams,
  ): TextEdit[] {
    return [];
  }

  formatDocumentOnType(
    _document: LangiumDocument,
    _params: DocumentOnTypeFormattingParams,
  ): TextEdit[] {
    return [];
  }

  get formatOnTypeOptions(): DocumentOnTypeFormattingOptions | undefined {
    return undefined;
  }
}

export const CodeSpecLSPModule = {
  validation: {
    ValidationRegistry: createWorkflowDocumentAnalysisValidationRegistry,
  },
  lsp: {
    Formatter: (services: LangiumServices) => new WorkflowFormatter(services),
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
