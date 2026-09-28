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
import {
  resolveWorkflowDefinitionFromAnalysis,
  resolveWorkflowHoverFromAnalysis,
} from "./definition.js";
import { formatDefinitionHover } from "./hover-format.js";
import {
  formatOpenEndedStatusHover,
  openEndedStatusHoverFieldAt,
} from "./hover-values.js";
import { WorkflowRepositoryIndex } from "./repository-index.js";
import {
  workflowSpecIndexDocumentNotification,
  type WorkflowSpecIndexDocumentUpdate,
} from "./spec-index-notification.js";
import { repositoryDocumentContext } from "./workspace-path.js";

type SemanticCancellationToken = NonNullable<
  Parameters<SemanticTokenProvider["semanticHighlight"]>[2]
>;

const repositoryIndexes = new WeakMap<object, WorkflowRepositoryIndex>();

function workflowRepositoryIndexFor(
  services: LangiumServices,
): WorkflowRepositoryIndex {
  const owner = services.shared as object;
  let index = repositoryIndexes.get(owner);
  if (!index) {
    index = new WorkflowRepositoryIndex(services);
    repositoryIndexes.set(owner, index);
    services.shared.lsp.Connection?.onNotification(
      workflowSpecIndexDocumentNotification,
      ({ uri, text }: WorkflowSpecIndexDocumentUpdate) => {
        index!.updateOpenSpecIndexDocument(uri, text);
      },
    );
  }
  return index;
}

interface DocumentAnalysisContext {
  readonly root: string;
  readonly path: string;
  readonly analysis: DocumentAnalysis;
}

async function analysisContextForDocument(
  services: LangiumServices,
  document: LangiumDocument,
): Promise<DocumentAnalysisContext | undefined> {
  const context = await repositoryDocumentContext(services, document.uri);
  if (!context) return undefined;
  return {
    ...context,
    analysis: workflowDocumentAnalysisService(services.shared).analyze({
      uri: document.uri.toString(),
      path: context.path,
      version: document.textDocument.version,
      source: document.textDocument.getText(),
    }),
  };
}

async function analysisForDocument(
  services: LangiumServices,
  document: LangiumDocument,
): Promise<DocumentAnalysis | undefined> {
  return (await analysisContextForDocument(services, document))?.analysis;
}

export class WorkflowHoverProvider implements HoverProvider {
  constructor(private readonly services: LangiumServices) {}

  async getHoverContent(
    document: LangiumDocument,
    params: HoverParams,
  ): Promise<Hover | undefined> {
    const context = await analysisContextForDocument(this.services, document);
    if (!context) return undefined;
    const symbol = context.analysis.hoverAt(params.position);
    if (!symbol) {
      const status = openEndedStatusHoverFieldAt(
        context.analysis,
        params.position,
      );
      if (!status) return undefined;
      return {
        contents: {
          kind: MarkupKind.Markdown,
          value: formatOpenEndedStatusHover(status.artifact, status.value),
        },
        range: Range.create(
          status.range.start.line,
          status.range.start.character,
          status.range.end.line,
          status.range.end.character,
        ),
      };
    }

    let kind: MarkupKind = MarkupKind.PlainText;
    let value = symbol.value;
    if (symbol.kind === "enum") {
      kind = MarkupKind.Markdown;
      value = symbol.documentation;
    } else if (symbol.kind === "reference") {
      const repositoryIndex = workflowRepositoryIndexFor(this.services);
      try {
        const checked = await repositoryIndex.get(context.root);
        const target = await resolveWorkflowHoverFromAnalysis(
          context.root,
          context.analysis,
          params.position,
          checked,
          workflowDocumentAnalysisService(this.services.shared),
          (path) => repositoryIndex.documentVersion(checked, path),
        );
        if (!target) return undefined;
        kind = MarkupKind.Markdown;
        value = formatDefinitionHover(
          target.definition.path,
          target.definition.line,
          target.content,
        );
      } catch {
        return undefined;
      }
    }
    return {
      contents: { kind, value },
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
    this.repositoryIndex = workflowRepositoryIndexFor(services);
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

    const checked = await this.repositoryIndex.get(context.root);
    const analysis = await analysisForDocument(this.services, document);
    if (!analysis) return undefined;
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

  override get tokenTypes(): Record<string, number> {
    const tokenTypes = super.tokenTypes;
    return {
      ...tokenTypes,
      workflowReference: Math.max(...Object.values(tokenTypes)) + 1,
    };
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
