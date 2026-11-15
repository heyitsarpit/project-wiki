import { RECORDS_DIR, isSpecPath } from "../records-dir.js";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { SimpleCache, URI } from "langium";
import type { LangiumServices } from "langium/lsp";

import {
  checkRepositoryWithSourceSnapshot,
  readCheckedRepositorySnapshot,
  type CheckedRepositorySnapshot,
} from "../checked-repository.js";
import {
  captureRepositorySourceSnapshot,
  overlayRepositorySourceSnapshot,
  type RepositorySourceSnapshot,
} from "../repository-discovery.js";
import type { RepositoryArtifactCodecObserver } from "../repository-discovery.js";
import { workflowDocumentAnalysisService } from "./document-analysis.js";

interface OpenTextDocument {
  readonly version?: number;
  getText(): string;
}

export interface WorkflowRepositoryIndexOptions {
  readonly captureSnapshot?: (
    root: string,
  ) => Promise<RepositorySourceSnapshot>;
  readonly check?: (
    root: string,
    source: RepositorySourceSnapshot,
  ) => Promise<CheckedRepositorySnapshot>;
  readonly artifactObserver?: RepositoryArtifactCodecObserver;
}

function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return (
    path === "" ||
    (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
  );
}

function pathFromUri(uri: string | URI): string {
  return (typeof uri === "string" ? URI.parse(uri) : uri).fsPath;
}

/** Caches parsed repository state until Langium reports a document or watched-file update. */
export class WorkflowRepositoryIndex {
  private readonly cache: SimpleCache<
    string,
    Promise<CheckedRepositorySnapshot>
  >;
  private readonly captureSnapshot: (
    root: string,
  ) => Promise<RepositorySourceSnapshot>;
  private readonly check: (
    root: string,
    source: RepositorySourceSnapshot,
  ) => Promise<CheckedRepositorySnapshot>;
  private readonly generations = new Map<string, number>();
  private readonly roots = new Set<string>();
  private readonly documentVersions = new WeakMap<
    object,
    ReadonlyMap<string, number | undefined>
  >();

  constructor(
    private readonly services: LangiumServices,
    options: WorkflowRepositoryIndexOptions = {},
  ) {
    this.cache = new SimpleCache();
    this.cache.onDispose(
      services.shared.workspace.DocumentBuilder.onUpdate((changed, deleted) =>
        this.invalidateUris([...changed, ...deleted]),
      ),
    );
    this.cache.onDispose(
      services.shared.lsp.DocumentUpdateHandler.onWatchedFilesChange(
        ({ changes }) => this.invalidateUris(changes.map(({ uri }) => uri)),
      ),
    );
    this.cache.onDispose(
      services.shared.workspace.TextDocuments.onDidOpen(({ document }) =>
        this.invalidateUris([document.uri]),
      ),
    );
    this.cache.onDispose(
      services.shared.workspace.TextDocuments.onDidChangeContent(
        ({ document }) => this.invalidateUris([document.uri]),
      ),
    );
    this.cache.onDispose(
      services.shared.workspace.TextDocuments.onDidSave(({ document }) =>
        this.invalidateUris([document.uri]),
      ),
    );
    this.cache.onDispose(
      services.shared.workspace.TextDocuments.onDidClose(({ document }) =>
        this.invalidateUris([document.uri]),
      ),
    );
    this.captureSnapshot =
      options.captureSnapshot ?? captureRepositorySourceSnapshot;
    this.check =
      options.check ??
      ((root, source) =>
        checkRepositoryWithSourceSnapshot(
          root,
          source,
          options.artifactObserver,
        ));
  }

  async get(rootDirectory: string): Promise<CheckedRepositorySnapshot> {
    const root = resolve(rootDirectory);
    this.roots.add(root);
    const generation = this.generations.get(root) ?? 0;
    const cached = this.cache.get(root);
    if (cached) {
      try {
        const snapshot = await cached;
        if (generation === (this.generations.get(root) ?? 0)) return snapshot;
      } catch (error) {
        if (generation === (this.generations.get(root) ?? 0)) throw error;
      }
      return this.get(root);
    }

    const pending = this.load(root);
    this.cache.set(root, pending);
    try {
      const snapshot = await pending;
      return generation === (this.generations.get(root) ?? 0)
        ? snapshot
        : this.get(root);
    } catch (error) {
      if (this.cache.get(root) === pending) this.cache.delete(root);
      if (generation !== (this.generations.get(root) ?? 0))
        return this.get(root);
      throw error;
    }
  }

  documentVersion(
    snapshot: CheckedRepositorySnapshot,
    path: string,
  ): number | undefined {
    return this.documentVersions.get(snapshot)?.get(path);
  }

  private invalidateUris(uris: readonly (string | URI)[]): void {
    for (const uri of uris) {
      const changedPath = pathFromUri(uri);
      for (const root of this.roots) {
        if (!isWithin(root, changedPath) && !isWithin(changedPath, root))
          continue;
        this.generations.set(root, (this.generations.get(root) ?? 0) + 1);
        this.cache.delete(root);
      }
    }
  }

  private async load(root: string): Promise<CheckedRepositorySnapshot> {
    let captured = await this.captureSnapshot(root);
    const versions = new Map<string, number | undefined>();
    for (const file of captured.files) {
      const uri = pathToFileURL(file.absolutePath).toString();
      const openDocument = this.services.shared.workspace.TextDocuments.get(
        uri,
      ) as OpenTextDocument | undefined;
      if (openDocument) {
        const source = openDocument.getText();
        versions.set(file.path, openDocument.version);
        captured = await overlayRepositorySourceSnapshot(
          root,
          captured,
          file.path,
          source,
        );
        if (
          isSpecPath(file.path) ||
          (file.path.startsWith(`${RECORDS_DIR}/plans/`) &&
            file.path.endsWith(".plan")) ||
          (file.path.startsWith(`${RECORDS_DIR}/tasks/`) &&
            file.path.endsWith(".task")) ||
          ((file.path.startsWith(`${RECORDS_DIR}/tasks/`) ||
            file.path.startsWith(`${RECORDS_DIR}/specs/`)) &&
            file.path.endsWith(".log"))
        ) {
          workflowDocumentAnalysisService(this.services.shared).analyze({
            uri,
            path: file.path,
            version: openDocument.version,
            source,
          });
        }
      }
    }

    const checked = await this.check(root, captured);
    if (!readCheckedRepositorySnapshot(checked)) {
      throw new Error(
        "Repository index received an unchecked repository view.",
      );
    }
    this.documentVersions.set(checked, versions);
    return checked;
  }
}
