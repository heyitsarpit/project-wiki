import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

import type { AstNode, LangiumDocument } from "langium";
import { AbstractSemanticTokenProvider } from "langium/lsp";
import type {
  DefinitionProvider,
  HoverProvider,
  LangiumServices,
  SemanticTokenAcceptor,
  SemanticTokenProvider,
} from "langium/lsp";
import {
  LocationLink,
  MarkupKind,
  Range,
  type DefinitionParams,
  type Hover,
  type HoverParams,
} from "vscode-languageserver";

import {
  workflowDocumentAnalysisService,
  type DocumentAnalysis,
} from "./document-analysis.js";
import { resolveWorkflowDefinitionFromAnalysis } from "./definition.js";
import { WorkflowRepositoryIndex } from "./repository-index.js";
import {
  workflowSpecIndexDocumentNotification,
  type WorkflowSpecIndexDocumentUpdate,
} from "./spec-index-notification.js";
import { repositoryDocumentContext } from "./workspace-path.js";

type SemanticCancellationToken = NonNullable<
  Parameters<SemanticTokenProvider["semanticHighlight"]>[2]
>;

async function analysisForDocument(
  services: LangiumServices,
  document: LangiumDocument,
): Promise<DocumentAnalysis | undefined> {
  const context = await repositoryDocumentContext(services, document.uri);
  if (!context) return undefined;
  return workflowDocumentAnalysisService(services.shared).analyze({
    uri: document.uri.toString(),
    path: context.path,
    version: document.textDocument.version,
    source: document.textDocument.getText(),
  });
}

export class WorkflowHoverProvider implements HoverProvider {
  constructor(private readonly services: LangiumServices) {}

  async getHoverContent(
    document: LangiumDocument,
    params: HoverParams,
  ): Promise<Hover | undefined> {
    const analysis = await analysisForDocument(this.services, document);
    const symbol = analysis?.hoverAt(params.position);
    if (!symbol) return undefined;
    return {
      contents: { kind: MarkupKind.PlainText, value: symbol.value },
      range: Range.create(
        symbol.range.start.line,
        symbol.range.start.character,
        symbol.range.end.line,
        symbol.range.end.character,
      ),
    };
  }
}

export class WorkflowDefinitionProvider implements DefinitionProvider {
  private readonly repositoryIndex: WorkflowRepositoryIndex;

  constructor(private readonly services: LangiumServices) {
    this.repositoryIndex = new WorkflowRepositoryIndex(services);
    services.shared.lsp.Connection?.onNotification(
      workflowSpecIndexDocumentNotification,
      ({ uri, text }: WorkflowSpecIndexDocumentUpdate) => {
        this.repositoryIndex.updateOpenSpecIndexDocument(uri, text);
      },
    );
  }

  async getDefinition(
    document: LangiumDocument,
    params: DefinitionParams,
  ): Promise<LocationLink[] | undefined> {
    const context = await repositoryDocumentContext(
      this.services,
      document.uri,
    );
    if (!context) return undefined;

    const analysis = await analysisForDocument(this.services, document);
    if (!analysis) return undefined;
    const checked = await this.repositoryIndex.get(context.root);
    const target = await resolveWorkflowDefinitionFromAnalysis(
      context.root,
      analysis,
      params.position,
      checked,
      workflowDocumentAnalysisService(this.services.shared),
      (path) => this.repositoryIndex.documentVersion(checked, path),
    );
    if (!target) return undefined;

    const targetUri = pathToFileURL(
      resolve(context.root, target.path),
    ).toString();
    const line = target.line - 1;
    const targetRange = Range.create(line, 0, line, target.endCharacter);
    const selectionRange = Range.create(
      line,
      target.startCharacter,
      line,
      target.endCharacter,
    );
    const originRange = Range.create(
      target.originLine - 1,
      target.originStartCharacter,
      target.originLine - 1,
      target.originEndCharacter,
    );
    return [
      LocationLink.create(targetUri, targetRange, selectionRange, originRange),
    ];
  }
}

export class WorkflowSemanticTokenProvider extends AbstractSemanticTokenProvider {
  constructor(private readonly services: LangiumServices) {
    super(services);
  }

  protected override async computeHighlighting(
    document: LangiumDocument,
    acceptor: SemanticTokenAcceptor,
    _cancelToken?: SemanticCancellationToken,
  ): Promise<void> {
    const analysis = await analysisForDocument(this.services, document);
    if (!analysis) return;

    for (const token of analysis.semanticTokens) {
      acceptor({
        line: token.line,
        char: token.character,
        length: token.length,
        type: token.type,
        modifier: token.modifier,
      });
    }
  }

  protected override highlightElement(
    _node: AstNode,
    _acceptor: SemanticTokenAcceptor,
  ): void {}
}
