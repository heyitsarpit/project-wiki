import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { URI } from "langium";
import type { LangiumServices } from "langium/lsp";

import {
  captureRepositorySourceSnapshot,
  discoverRepository,
} from "../repository-discovery.js";
import { WorkflowRepositoryIndex } from "../vscode/repository-index.js";
import { resolveWorkflowDefinition } from "../vscode/definition.js";

const fixtureRoot = new URL(
  "../../test/fixtures/vscode/input/repository/",
  import.meta.url,
);

interface OpenTextDocument {
  getText(): string;
}

interface TestServices {
  readonly services: LangiumServices;
  readonly updates: ((
    changed: URI[],
    deleted: URI[],
  ) => void | Promise<void>)[];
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
    (
      listener: (event: {
        readonly document: { readonly uri: string };
      }) => void,
    ) => {
      listeners.push((uri) => listener({ document: { uri } }));
      return { dispose: () => undefined };
    };
  const services = {
    shared: {
      lsp: {
        DocumentUpdateHandler: {
          onWatchedFilesChange(
            listener: (params: {
              readonly changes: readonly unknown[];
            }) => void,
          ) {
            watchedFilesChanged.push((uri) => listener({ changes: [{ uri }] }));
            return { dispose: () => undefined };
          },
        },
      },
      workspace: {
        DocumentBuilder: {
          onUpdate(
            listener: (changed: URI[], deleted: URI[]) => void | Promise<void>,
          ) {
            updates.push(listener);
            return { dispose: () => undefined };
          },
        },
        TextDocuments: {
          get(uri: string | URI) {
            return openDocuments.get(
              typeof uri === "string" ? uri : uri.toString(),
            );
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
  const root = await mkdtemp(
    join(tmpdir(), "workflow-vscode-repository-index-"),
  );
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

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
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
  const { services } = testServices();
  const index = new WorkflowRepositoryIndex(services);
  index.updateOpenSpecIndexDocument(
    pathToFileURL(indexPath).toString(),
    "specs/a/Shared.spec\nspecs/b/Added.spec\nspecs/z/Shared.spec\n",
  );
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

  index.updateOpenSpecIndexDocument(pathToFileURL(indexPath).toString(), null);
  assert.equal(
    await resolveWorkflowDefinition(
      root,
      referenceSource(reference),
      referencePosition(reference),
      index,
    ),
    undefined,
    "closing the index discards the unsaved path and restores the saved file contents",
  );
});

test("definition index caches once and each document or filesystem event invalidates it", async (t) => {
  const root = await fixtureRepository(t);
  const targetPath = join(root, "workflow/tasks/RebuildWorkflow/P1.task");
  const original = await readFile(targetPath, "utf8");
  const targetUri = pathToFileURL(targetPath).toString();
  const {
    services,
    updates,
    openDocuments,
    documentOpened,
    documentChanged,
    documentSaved,
    documentClosed,
    watchedFilesChanged,
  } = testServices();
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
  const repeated = await resolveWorkflowDefinition(
    root,
    source,
    position,
    index,
  );
  assert.equal(first?.line, 4);
  assert.equal(repeated?.line, 4);
  assert.equal(
    scans,
    1,
    "a repeated definition request reuses the parsed repository snapshot",
  );
  assert.equal(
    parses,
    1,
    "a repeated definition request does not reparse repository artifacts",
  );

  openDocuments.set(targetUri, { getText: () => `\n${original}` });
  for (const update of documentOpened) update(targetUri);
  assert.equal(
    (await resolveWorkflowDefinition(root, source, position, index))?.line,
    5,
  );
  assert.equal(scans, 2, "opening a document invalidates the cached snapshot");
  assert.equal(parses, 2, "opening a document reparses the repository once");

  openDocuments.set(targetUri, { getText: () => `\n\n${original}` });
  for (const update of documentChanged) update(targetUri);
  assert.equal(
    (await resolveWorkflowDefinition(root, source, position, index))?.line,
    6,
  );
  assert.equal(scans, 3, "changing a document invalidates the cached snapshot");
  assert.equal(parses, 3, "changing a document reparses the repository once");

  await writeFile(targetPath, `\n\n${original}`, "utf8");
  for (const update of documentSaved) update(targetUri);
  assert.equal(
    (await resolveWorkflowDefinition(root, source, position, index))?.line,
    6,
  );
  assert.equal(scans, 4, "saving a document invalidates the cached snapshot");
  assert.equal(parses, 4, "saving a document reparses the repository once");

  openDocuments.set(targetUri, { getText: () => `\n\n\n${original}` });
  for (const update of documentChanged) update(targetUri);
  assert.equal(
    (await resolveWorkflowDefinition(root, source, position, index))?.line,
    7,
  );
  assert.equal(
    scans,
    5,
    "a later unsaved change is reflected in the target line",
  );
  assert.equal(parses, 5, "each later change reparses only once");

  openDocuments.delete(targetUri);
  for (const update of documentClosed) update(targetUri);
  assert.equal(
    (await resolveWorkflowDefinition(root, source, position, index))?.line,
    6,
  );
  assert.equal(scans, 6, "closing a document removes its unsaved overlay");
  assert.equal(
    parses,
    6,
    "closing a document reparses the saved repository once",
  );

  await writeFile(targetPath, `\n\n\n${original}`, "utf8");
  for (const update of watchedFilesChanged) update(targetUri);
  assert.equal(
    (await resolveWorkflowDefinition(root, source, position, index))?.line,
    7,
  );
  assert.equal(
    scans,
    7,
    "a watched-file event alone invalidates the cached snapshot",
  );
  assert.equal(parses, 7, "a watched-file event reparses the repository once");

  await writeFile(targetPath, `\n\n\n\n${original}`, "utf8");
  for (const update of updates) await update([URI.file(targetPath)], []);
  assert.equal(
    (await resolveWorkflowDefinition(root, source, position, index))?.line,
    8,
  );
  assert.equal(
    scans,
    8,
    "a document-builder event alone invalidates the cached snapshot",
  );
  assert.equal(
    parses,
    8,
    "a document-builder event reparses the repository once",
  );
});

test("in-flight definition retries when a document update invalidates its snapshot", async (t) => {
  const root = await fixtureRepository(t);
  const targetPath = join(root, "workflow/tasks/RebuildWorkflow/P1.task");
  const original = await readFile(targetPath, "utf8");
  const targetUri = pathToFileURL(targetPath).toString();
  const { services, openDocuments, documentChanged } = testServices();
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
  releaseDiscovery.resolve();

  const target = await pending;
  assert.equal(target?.line, 5);
  assert.equal(
    scans,
    2,
    "the request rescans after its first snapshot was invalidated",
  );
  assert.equal(
    parses,
    2,
    "the request reparses instead of returning an in-flight stale model",
  );
});

test("in-flight definition retries if an invalidated snapshot load rejects", async (t) => {
  const root = await fixtureRepository(t);
  const targetPath = join(root, "workflow/tasks/RebuildWorkflow/P1.task");
  const original = await readFile(targetPath, "utf8");
  const targetUri = pathToFileURL(targetPath).toString();
  const { services, openDocuments, documentChanged } = testServices();
  const captureStarted = deferred();
  const releaseCapture = deferred();
  let scans = 0;
  let parses = 0;
  const index = new WorkflowRepositoryIndex(services, {
    captureSnapshot: async (directory) => {
      scans += 1;
      if (scans === 1) {
        captureStarted.resolve();
        await releaseCapture.promise;
        throw new Error("stale snapshot became unreadable");
      }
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
  const firstRequest = resolveWorkflowDefinition(root, source, position, index);

  await captureStarted.promise;
  const concurrentRequest = resolveWorkflowDefinition(
    root,
    source,
    position,
    index,
  );
  openDocuments.set(targetUri, { getText: () => `\n${original}` });
  for (const update of documentChanged) update(targetUri);
  releaseCapture.resolve();

  const [firstTarget, concurrentTarget] = await Promise.all([
    firstRequest,
    concurrentRequest,
  ]);
  assert.equal(firstTarget?.line, 5);
  assert.equal(concurrentTarget?.line, 5);
  assert.equal(scans, 2, "all requests retry against one fresh snapshot");
  assert.equal(
    parses,
    1,
    "the failed stale load is not parsed and the retry parses once",
  );
});
