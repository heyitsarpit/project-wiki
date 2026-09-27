import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { SimpleCache, URI } from "langium";
import type { LangiumServices } from "langium/lsp";

import {
  captureRepositorySourceSnapshot,
  discoverRepository,
  type RepositoryDiscovery,
  type RepositorySourceSnapshot,
} from "../repository-discovery.js";

export interface WorkflowRepositorySnapshot {
  readonly discovery: RepositoryDiscovery;
  readonly source: RepositorySourceSnapshot;
  readonly specIndexContent?: string;
}

export interface WorkflowRepositoryIndexOptions {
  readonly captureSnapshot?: (root: string) => Promise<RepositorySourceSnapshot>;
  readonly discover?: (
    root: string,
    source: RepositorySourceSnapshot,
  ) => Promise<RepositoryDiscovery>;
}

function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

function pathFromUri(uri: string | URI): string {
  return (typeof uri === "string" ? URI.parse(uri) : uri).fsPath;
}

/** Caches parsed repository state until Langium reports a document or watched-file update. */
export class WorkflowRepositoryIndex {
  private readonly cache: SimpleCache<string, Promise<WorkflowRepositorySnapshot>>;
  private readonly captureSnapshot: (root: string) => Promise<RepositorySourceSnapshot>;
  private readonly discover: (
    root: string,
    source: RepositorySourceSnapshot,
  ) => Promise<RepositoryDiscovery>;
  private readonly generations = new Map<string, number>();
  private readonly roots = new Set<string>();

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
      services.shared.lsp.DocumentUpdateHandler.onWatchedFilesChange(({ changes }) =>
        this.invalidateUris(changes.map(({ uri }) => uri)),
      ),
    );
    this.cache.onDispose(
      services.shared.workspace.TextDocuments.onDidOpen(({ document }) =>
        this.invalidateUris([document.uri]),
      ),
    );
    this.cache.onDispose(
      services.shared.workspace.TextDocuments.onDidChangeContent(({ document }) =>
        this.invalidateUris([document.uri]),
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
    this.captureSnapshot = options.captureSnapshot ?? captureRepositorySourceSnapshot;
    this.discover = options.discover ?? discoverRepository;
  }

  async get(rootDirectory: string): Promise<WorkflowRepositorySnapshot> {
    const root = resolve(rootDirectory);
    this.roots.add(root);
    const generation = this.generations.get(root) ?? 0;
    const cached = this.cache.get(root);
    if (cached) {
      const snapshot = await cached;
      return generation === (this.generations.get(root) ?? 0) ? snapshot : this.get(root);
    }

    const pending = this.load(root);
    this.cache.set(root, pending);
    try {
      const snapshot = await pending;
      return generation === (this.generations.get(root) ?? 0) ? snapshot : this.get(root);
    } catch (error) {
      if (this.cache.get(root) === pending) this.cache.delete(root);
      throw error;
    }
  }

  private invalidateUris(uris: readonly (string | URI)[]): void {
    for (const uri of uris) {
      const changedPath = pathFromUri(uri);
      for (const root of this.roots) {
        if (!isWithin(root, changedPath) && !isWithin(changedPath, root)) continue;
        this.generations.set(root, (this.generations.get(root) ?? 0) + 1);
        this.cache.delete(root);
      }
    }
  }

  private async load(root: string): Promise<WorkflowRepositorySnapshot> {
    const captured = await this.captureSnapshot(root);
    const contents = new Map(captured.contents);
    for (const file of captured.files) {
      const openDocument = this.services.shared.workspace.TextDocuments.get(
        pathToFileURL(file.absolutePath).toString(),
      );
      if (openDocument) contents.set(file.path, openDocument.getText());
    }
    const source = { ...captured, contents };
    const discovery = await this.discover(root, source);

    let specIndexContent: string | undefined;
    const indexPath = join(root, "spec.index");
    try {
      const details = await lstat(indexPath);
      if (details.isFile() && !details.isSymbolicLink()) {
        specIndexContent = await readFile(indexPath, "utf8");
        const openIndex = this.services.shared.workspace.TextDocuments.get(
          pathToFileURL(indexPath).toString(),
        );
        if (openIndex) specIndexContent = openIndex.getText();
      }
    } catch {
      // A missing or unreadable index prevents @spec resolution, while other artifact kinds remain usable.
    }

    return { discovery, source, specIndexContent };
  }
}
