import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { URI } from "langium";
import type { LangiumServices } from "langium/lsp";

import { captureRepositorySourceSnapshot, discoverRepository } from "../repository-discovery.js";
import { WorkflowRepositoryIndex } from "../vscode/repository-index.js";
import { resolveWorkflowDefinition } from "../vscode/definition.js";

const fixtureRoot = new URL("../../test/fixtures/vscode/input/repository/", import.meta.url);

interface OpenTextDocument {
  getText(): string;
}

interface TestServices {
  readonly services: LangiumServices;
  readonly updates: ((changed: URI[], deleted: URI[]) => void | Promise<void>)[];
  readonly openDocuments: Map<string, OpenTextDocument>;
  readonly documentOpened: ((uri: string) => void)[];
  readonly documentChanged: ((uri: string) => void)[];
  readonly documentSaved: ((uri: string) => void)[];
  readonly documentClosed: ((uri: string) => void)[];
  readonly watchedFilesChanged: ((uri: string) => void)[];
}

function testServices(): TestServices {
  const updates: TestServices["updates"] = [];
  const openDocuments = new Map<string, OpenTextDocument>();
  const documentOpened: TestServices["documentOpened"] = [];
  const documentChanged: TestServices["documentChanged"] = [];
  const documentSaved: TestServices["documentSaved"] = [];
  const documentClosed: TestServices["documentClosed"] = [];
  const watchedFilesChanged: TestServices["watchedFilesChanged"] = [];
  const subscribe =
    (listeners: ((uri: string) => void)[]) =>
    (listener: (event: { readonly document: { readonly uri: string } }) => void) => {
      listeners.push((uri) => listener({ document: { uri } }));
      return { dispose: () => undefined };
    };
  const services = {
    shared: {
      lsp: {
        DocumentUpdateHandler: {
          onWatchedFilesChange(
            listener: (params: { readonly changes: readonly unknown[] }) => void,
          ) {
            watchedFilesChanged.push((uri) => listener({ changes: [{ uri }] }));
            return { dispose: () => undefined };
          },
        },
      },
      workspace: {
        DocumentBuilder: {
          onUpdate(listener: (changed: URI[], deleted: URI[]) => void | Promise<void>) {
            updates.push(listener);
            return { dispose: () => undefined };
          },
        },
        TextDocuments: {
          get(uri: string | URI) {
            return openDocuments.get(typeof uri === "string" ? uri : uri.toString());
          },
          onDidOpen: subscribe(documentOpened),
          onDidChangeContent: subscribe(documentChanged),
          onDidSave: subscribe(documentSaved),
          onDidClose: subscribe(documentClosed),
        },
      },
    },
  } as unknown as LangiumServices;
  return {
    services,
    updates,
    openDocuments,
    documentOpened,
    documentChanged,
    documentSaved,
    documentClosed,
    watchedFilesChanged,
  };
}

async function fixtureRepository(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-vscode-repository-index-"));
  await cp(fixtureRoot, root, { recursive: true });
  t.after(async () => rm(root, { recursive: true, force: true }));
  return root;
}

function referencePosition(reference: string): {
  readonly line: number;
  readonly character: number;
} {
  const source = `DERIVES_FROM [${reference}]\n`;
  return { line: 0, character: source.indexOf(reference) };
}

function referenceSource(reference: string): string {
  return `DERIVES_FROM [${reference}]\n`;
}

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("definition targets use unsaved open document lines", async (t) => {
  const root = await fixtureRepository(t);
  const targetPath = join(root, "specs/z/Shared.spec");
  const sourceOnDisk = await readFile(targetPath, "utf8");
  const { services, openDocuments } = testServices();
  openDocuments.set(pathToFileURL(targetPath).toString(), {
    getText: () => `\n${sourceOnDisk}`,
  });
  const index = new WorkflowRepositoryIndex(services);
  const source = referenceSource("@spec.BetaSpec.R1");

  const target = await resolveWorkflowDefinition(
    root,
    source,
    referencePosition("@spec.BetaSpec.R1"),
    index,
  );

  assert.ok(target);
  assert.equal(target.path, "specs/z/Shared.spec");
  assert.equal(target.line, 20);
});

test("unsaved spec.index additions can target saved unopened spec files", async (t) => {
  const root = await fixtureRepository(t);
  const newSpecPath = join(root, "specs/b/Added.spec");
  await mkdir(join(root, "specs/b"), { recursive: true });
  await writeFile(
    newSpecPath,
    "spec Added\nstatus proposed\nrequirements\n    R1 Added through the open index.\n",
    "utf8",
  );
  const indexPath = join(root, "spec.index");
  const { services, openDocuments } = testServices();
  openDocuments.set(pathToFileURL(indexPath).toString(), {
    getText: () => "specs/a/Shared.spec\nspecs/b/Added.spec\nspecs/z/Shared.spec\n",
  });
  const index = new WorkflowRepositoryIndex(services);
  const reference = "@spec.Added.R1";
  const target = await resolveWorkflowDefinition(
    root,
    referenceSource(reference),
    referencePosition(reference),
    index,
  );

  assert.ok(target);
  assert.equal(target.path, "specs/b/Added.spec");
  assert.equal(target.line, 4);
});

test("definition index scans once, then refreshes after document and filesystem changes", async (t) => {
  const root = await fixtureRepository(t);
  const targetPath = join(root, "workflow/tasks/RebuildWorkflow/P1.task");
  const original = await readFile(targetPath, "utf8");
  const { services, updates, openDocuments, documentOpened, documentChanged, watchedFilesChanged } =
    testServices();
  let scans = 0;
  let parses = 0;
  const index = new WorkflowRepositoryIndex(services, {
    captureSnapshot: async (directory) => {
      scans += 1;
      return captureRepositorySourceSnapshot(directory);
    },
    discover: async (directory, snapshot) => {
      parses += 1;
      return discoverRepository(directory, snapshot);
    },
  });
  const reference = "@task.RebuildWorkflow.T1A";
  const source = referenceSource(reference);
  const position = referencePosition(reference);

  const first = await resolveWorkflowDefinition(root, source, position, index);
  const repeated = await resolveWorkflowDefinition(root, source, position, index);
  assert.equal(first?.line, 4);
  assert.equal(repeated?.line, 4);
  assert.equal(scans, 1, "a repeated definition request reuses the parsed repository snapshot");
  assert.equal(parses, 1, "a repeated definition request does not reparse repository artifacts");

  openDocuments.set(pathToFileURL(targetPath).toString(), { getText: () => `\n${original}` });
  for (const update of documentOpened) update(pathToFileURL(targetPath).toString());
  for (const update of documentChanged) update(pathToFileURL(targetPath).toString());
  const afterDocumentChange = await resolveWorkflowDefinition(root, source, position, index);
  assert.equal(afterDocumentChange?.line, 5);
  assert.equal(scans, 2, "an open-document update invalidates the cached snapshot");
  assert.equal(parses, 2, "an open-document update reparses the changed repository snapshot once");

  openDocuments.delete(pathToFileURL(targetPath).toString());
  await writeFile(targetPath, `\n\n${original}`, "utf8");
  for (const update of watchedFilesChanged) update(pathToFileURL(targetPath).toString());
  for (const update of updates) await update([URI.file(targetPath)], []);
  const afterFilesystemChange = await resolveWorkflowDefinition(root, source, position, index);
  assert.equal(afterFilesystemChange?.line, 6);
  assert.equal(scans, 3, "a watched filesystem update invalidates the cached snapshot");
  assert.equal(
    parses,
    3,
    "a watched filesystem update reparses the changed repository snapshot once",
  );
});

test("in-flight definition retries when a document and watched-file update invalidate its snapshot", async (t) => {
  const root = await fixtureRepository(t);
  const targetPath = join(root, "workflow/tasks/RebuildWorkflow/P1.task");
  const original = await readFile(targetPath, "utf8");
  const targetUri = pathToFileURL(targetPath).toString();
  const { services, openDocuments, documentChanged, watchedFilesChanged } = testServices();
  const discoveryStarted = deferred();
  const releaseDiscovery = deferred();
  let scans = 0;
  let parses = 0;
  const index = new WorkflowRepositoryIndex(services, {
    captureSnapshot: async (directory) => {
      scans += 1;
      return captureRepositorySourceSnapshot(directory);
    },
    discover: async (directory, snapshot) => {
      const discovery = await discoverRepository(directory, snapshot);
      parses += 1;
      if (parses === 1) {
        discoveryStarted.resolve();
        await releaseDiscovery.promise;
      }
      return discovery;
    },
  });
  const reference = "@task.RebuildWorkflow.T1A";
  const pending = resolveWorkflowDefinition(
    root,
    referenceSource(reference),
    referencePosition(reference),
    index,
  );

  await discoveryStarted.promise;
  openDocuments.set(targetUri, { getText: () => `\n${original}` });
  for (const update of documentChanged) update(targetUri);
  for (const update of watchedFilesChanged) update(targetUri);
  releaseDiscovery.resolve();

  const target = await pending;
  assert.equal(target?.line, 5);
  assert.equal(scans, 2, "the request rescans after its first snapshot was invalidated");
  assert.equal(parses, 2, "the request reparses instead of returning an in-flight stale model");
});
