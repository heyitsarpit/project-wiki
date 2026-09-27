import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, relative, sep } from "node:path";

import { URI } from "langium";
import type { LangiumServices } from "langium/lsp";

export interface RepositoryDocumentContext {
  readonly root: string;
  /** Repository-relative POSIX path. */
  readonly path: string;
}

function toFilePath(uri: URI | string): string {
  return (typeof uri === "string" ? URI.parse(uri) : uri).fsPath;
}

function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function hasRegularSpecIndex(directory: string): Promise<boolean> {
  try {
    const details = await lstat(`${directory}/spec.index`);
    return details.isFile() && !details.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Find the repository root from the open document and Langium workspace folders. */
export async function repositoryDocumentContext(
  services: LangiumServices,
  documentUri: URI,
): Promise<RepositoryDocumentContext | undefined> {
  const documentPath = documentUri.fsPath;

  let indexedDirectory = dirname(documentPath);
  while (true) {
    if (await hasRegularSpecIndex(indexedDirectory)) {
      const path = relative(indexedDirectory, documentPath);
      if (path && path !== ".." && !path.startsWith(`..${sep}`)) {
        return { root: indexedDirectory, path: path.split(sep).join("/") };
      }
    }
    const parent = dirname(indexedDirectory);
    if (parent === indexedDirectory) break;
    indexedDirectory = parent;
  }

  const folders = services.shared.workspace.WorkspaceManager.workspaceFolders ?? [];
  const folderRoots = folders
    .map((folder) => toFilePath(folder.uri))
    .filter((folder) => isWithin(folder, documentPath))
    .sort((left, right) => right.length - left.length);

  for (const root of folderRoots) {
    const path = relative(root, documentPath);
    if (path && path !== ".." && !path.startsWith(`..${sep}`)) {
      return { root, path: path.split(sep).join("/") };
    }
  }

  const pathSegments = documentPath.split(sep);
  const workflowIndex = pathSegments.findIndex(
    (segment, index) =>
      segment === "workflow" && ["plans", "tasks"].includes(pathSegments[index + 1] ?? ""),
  );
  if (workflowIndex > 0) {
    const root = pathSegments.slice(0, workflowIndex).join(sep) || sep;
    const path = pathSegments.slice(workflowIndex).join("/");
    return { root, path };
  }

  let directory = dirname(documentPath);
  while (true) {
    if (await hasRegularSpecIndex(directory)) {
      const path = relative(directory, documentPath);
      if (path && path !== ".." && !path.startsWith(`..${sep}`)) {
        return { root: directory, path: path.split(sep).join("/") };
      }
    }
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}
