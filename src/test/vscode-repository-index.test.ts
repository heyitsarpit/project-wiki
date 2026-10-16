import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

import { URI } from "langium";
import type { LangiumServices } from "langium/lsp";

import { captureRepositorySourceSnapshot } from "../repository-discovery.js";
import {
  checkRepositoryWithSourceSnapshot,
  readCheckedRepositorySnapshot,
} from "../checked-repository.js";
import { resolveWorkflowDefinitionFromAnalysis } from "../vscode/definition.js";
import {
  WorkflowDocumentAnalysisService,
  workflowDocumentAnalysisService,
} from "../vscode/document-analysis.js";
import { WorkflowRepositoryIndex } from "../vscode/repository-index.js";

const fixtureRoot = new URL(
  "../../test/fixtures/vscode/input/repository/",
  import.meta.url,
);

interface OpenTextDocument {
  readonly version?: number;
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

function referenceDocument(reference: string): {
  readonly path: string;
  readonly source: string;
} {
  if (reference.startsWith("@plan.")) {
    return {
      path: "workflow/tasks/DefinitionSource/epic.task",
      source: [
        "epic RebuildWorkflow",
        "    title Definition source",
        "    status active",
        `    derives_from [${reference}]`,
        "",
      ].join("\n"),
    };
  }
  if (reference.startsWith("@task.")) {
    return {
      path: "workflow/tasks/DefinitionSource/P9.task",
      source: [
        "phase P9",
        "    title Definition source",
        "    tasks",
        "        T9",
        "            title Reference source",
        "            status open",
        "            priority low",
        `            blocked_by [${reference}]`,
        "",
      ].join("\n"),
    };
  }
  return {
    path: "specs/Origin.spec",
    source: [
      "spec Origin",
      "status proposed",
      "basis inferred",
      "location tests",
      `derives_from [${reference}]`,
      "",
    ].join("\n"),
  };
}

async function resolveDefinition(
  root: string,
  reference: string,
  index: WorkflowRepositoryIndex,
  services: LangiumServices,
) {
  const { path, source } = referenceDocument(reference);
  const uri = pathToFileURL(join(root, path)).toString();
  const service = workflowDocumentAnalysisService(services.shared);
  const analysis = service.analyze({ uri, path, version: 1, source });
  const admitted = analysis.references.find(({ value }) => value === reference);
  assert.ok(admitted, `codec must admit ${reference}`);
  const checked = await index.get(root);
  return resolveWorkflowDefinitionFromAnalysis(
    root,
    analysis,
    admitted.range.start,
    checked,
    service,
    (targetPath) => index.documentVersion(checked, targetPath),
  );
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

  const target = await resolveDefinition(
    root,
    "@spec.BetaSpec.R1",
    index,
    services,
  );

  assert.ok(target);
  assert.equal(target.path, "specs/z/Shared.spec");
  assert.equal(target.line, 20);
});

test("checked cross-file discovery reuses the open document codec model", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-vscode-shared-codec-analysis-"),
  );
  const targetPath = join(root, "specs", "Shared.spec");
  await mkdir(join(root, "specs"), { recursive: true });
  const source = [
    "spec Shared",
    "status proposed",
    "basis inferred",
    "location tests",
    "requirements",
    "    R1 Shared declaration",
    "",
  ].join("\n");
  await writeFile(targetPath, source, "utf8");
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/Shared.spec\n",
    "utf8",
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const targetUri = pathToFileURL(targetPath).toString();
  const { services, openDocuments } = testServices();
  openDocuments.set(targetUri, { version: 7, getText: () => source });
  let editorParses = 0;
  let editorDecodes = 0;
  let repositoryParses = 0;
  let repositoryDecodes = 0;
  const analysis = new WorkflowDocumentAnalysisService({
    onLayoutParse: () => editorParses++,
    onSchemaDecode: () => editorDecodes++,
  }).analyze({
    uri: targetUri,
    path: "specs/Shared.spec",
    version: 7,
    source,
  });
  assert.ok(analysis.artifactKind === "spec");
  const codecModel = structuredClone(analysis.model);
  Reflect.set(analysis.model, "name", "MutatedByEditorConsumer");

  const checked = await new WorkflowRepositoryIndex(services, {
    artifactObserver: {
      onLayoutParse: () => repositoryParses++,
      onSchemaDecode: () => repositoryDecodes++,
    },
  }).get(root);
  const data = readCheckedRepositorySnapshot(checked);
  const discovered = data?.discovery.specs.find(
    ({ path }) => path === "specs/Shared.spec",
  );
  assert.ok(discovered);
  assert.deepEqual(
    discovered.model,
    codecModel,
    "checked discovery reuses the private codec projection, not mutable editor output",
  );
  assert.equal(editorParses, 1);
  assert.equal(editorDecodes, 1);
  assert.equal(repositoryParses, 0);
  assert.equal(repositoryDecodes, 0);
});

test("definition rejects an origin analysis made stale while the checked snapshot loads", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-vscode-origin-race-"));
  const originPath = join(root, "specs", "Origin.spec");
  const targetPath = join(root, "specs", "Beta.spec");
  await mkdir(join(root, "specs"), { recursive: true });
  const targetSource = [
    "spec Beta",
    "status proposed",
    "basis inferred",
    "location tests",
    "requirements",
    "    R1 Target requirement",
    "",
  ].join("\n");
  const originVersionOne = [
    "spec Origin",
    "status proposed",
    "basis inferred",
    "location tests",
    "derives_from [@spec.Beta.R1]",
    "",
  ].join("\n");
  const originVersionTwo = `\n${originVersionOne}`;
  await writeFile(originPath, originVersionOne, "utf8");
  await writeFile(targetPath, targetSource, "utf8");
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/Beta.spec\nspecs/Origin.spec\n",
    "utf8",
  );
  t.after(async () => rm(root, { recursive: true, force: true }));

  const originUri = pathToFileURL(originPath).toString();
  const { services, openDocuments, documentChanged } = testServices();
  openDocuments.set(originUri, {
    version: 1,
    getText: () => originVersionOne,
  });
  const service = workflowDocumentAnalysisService(services.shared);
  const oldAnalysis = service.analyze({
    uri: originUri,
    path: "specs/Origin.spec",
    version: 1,
    source: originVersionOne,
  });
  const admitted = oldAnalysis.references.find(
    ({ value }) => value === "@spec.Beta.R1",
  );
  assert.ok(admitted);

  const captureStarted = deferred();
  const releaseCapture = deferred();
  let captures = 0;
  const index = new WorkflowRepositoryIndex(services, {
    captureSnapshot: async (directory) => {
      captures++;
      if (captures === 1) {
        captureStarted.resolve();
        await releaseCapture.promise;
      }
      return captureRepositorySourceSnapshot(directory);
    },
  });
  const pending = index.get(root);
  await captureStarted.promise;

  openDocuments.set(originUri, {
    version: 2,
    getText: () => originVersionTwo,
  });
  for (const update of documentChanged) update(originUri);
  releaseCapture.resolve();

  const checked = await pending;
  const checkedData = readCheckedRepositorySnapshot(checked);
  assert.equal(
    checkedData?.sourceSnapshot.contents.get("specs/Origin.spec"),
    originVersionTwo,
  );
  assert.equal(
    await resolveWorkflowDefinitionFromAnalysis(
      root,
      oldAnalysis,
      admitted.range.start,
      checked,
      service,
      (path) => index.documentVersion(checked, path),
    ),
    undefined,
    "a definition request must not resolve an old source range against a newer checked view",
  );

  const oldVersionAnalysis = service.analyze({
    uri: originUri,
    path: "specs/Origin.spec",
    version: 1,
    source: originVersionTwo,
  });
  const currentSourceReference = oldVersionAnalysis.references.find(
    ({ value }) => value === "@spec.Beta.R1",
  );
  assert.ok(currentSourceReference);
  assert.equal(
    await resolveWorkflowDefinitionFromAnalysis(
      root,
      oldVersionAnalysis,
      currentSourceReference.range.start,
      checked,
      service,
      (path) => index.documentVersion(checked, path),
    ),
    undefined,
    "matching source bytes still reject a stale open-document version",
  );
});

test("unsaved workflow/spec.index additions can target saved unopened spec files", async (t) => {
  const root = await fixtureRepository(t);
  const newSpecPath = join(root, "specs/b/Added.spec");
  await mkdir(join(root, "specs/b"), { recursive: true });
  await writeFile(
    newSpecPath,
    "spec Added\nstatus proposed\nrequirements\n    R1 Added through the open index.\n",
    "utf8",
  );
  const indexPath = join(root, "workflow/spec.index");
  const { services } = testServices();
  const index = new WorkflowRepositoryIndex(services);
  index.updateOpenSpecIndexDocument(
    pathToFileURL(indexPath).toString(),
    "specs/a/Shared.spec\nspecs/b/Added.spec\nspecs/z/Shared.spec\n",
  );
  const reference = "@spec.Added.R1";
  const target = await resolveDefinition(root, reference, index, services);

  assert.ok(target);
  assert.equal(target.path, "specs/b/Added.spec");
  assert.equal(target.line, 4);

  index.updateOpenSpecIndexDocument(pathToFileURL(indexPath).toString(), null);
  assert.equal(
    await resolveDefinition(root, reference, index, services),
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
  let checks = 0;
  const index = new WorkflowRepositoryIndex(services, {
    captureSnapshot: async (directory) => {
      scans += 1;
      return captureRepositorySourceSnapshot(directory);
    },
    check: async (directory, snapshot, specIndexContents) => {
      checks += 1;
      return checkRepositoryWithSourceSnapshot(
        directory,
        snapshot,
        undefined,
        specIndexContents === undefined ? {} : { specIndexContents },
      );
    },
  });
  const reference = "@task.RebuildWorkflow.T1A";

  const first = await resolveDefinition(root, reference, index, services);
  const repeated = await resolveDefinition(root, reference, index, services);
  assert.equal(first?.line, 4);
  assert.equal(repeated?.line, 4);
  assert.equal(
    scans,
    1,
    "a repeated definition request reuses the checked repository snapshot",
  );
  assert.equal(
    checks,
    1,
    "a repeated definition request does not recheck repository artifacts",
  );

  openDocuments.set(targetUri, { getText: () => `\n${original}` });
  for (const update of documentOpened) update(targetUri);
  assert.equal(
    (await resolveDefinition(root, reference, index, services))?.line,
    5,
  );
  assert.equal(scans, 2, "opening a document invalidates the cached snapshot");
  assert.equal(checks, 2, "opening a document checks the repository once");

  openDocuments.set(targetUri, { getText: () => `\n\n${original}` });
  for (const update of documentChanged) update(targetUri);
  assert.equal(
    (await resolveDefinition(root, reference, index, services))?.line,
    6,
  );
  assert.equal(scans, 3, "changing a document invalidates the cached snapshot");
  assert.equal(checks, 3, "changing a document checks the repository once");

  await writeFile(targetPath, `\n\n${original}`, "utf8");
  for (const update of documentSaved) update(targetUri);
  assert.equal(
    (await resolveDefinition(root, reference, index, services))?.line,
    6,
  );
  assert.equal(scans, 4, "saving a document invalidates the cached snapshot");
  assert.equal(checks, 4, "saving a document checks the repository once");

  openDocuments.set(targetUri, { getText: () => `\n\n\n${original}` });
  for (const update of documentChanged) update(targetUri);
  assert.equal(
    (await resolveDefinition(root, reference, index, services))?.line,
    7,
  );
  assert.equal(
    scans,
    5,
    "a later unsaved change is reflected in the target line",
  );
  assert.equal(checks, 5, "each later change checks the repository once");

  openDocuments.delete(targetUri);
  for (const update of documentClosed) update(targetUri);
  assert.equal(
    (await resolveDefinition(root, reference, index, services))?.line,
    6,
  );
  assert.equal(scans, 6, "closing a document removes its unsaved overlay");
  assert.equal(
    checks,
    6,
    "closing a document reparses the saved repository once",
  );

  await writeFile(targetPath, `\n\n\n${original}`, "utf8");
  for (const update of watchedFilesChanged) update(targetUri);
  assert.equal(
    (await resolveDefinition(root, reference, index, services))?.line,
    7,
  );
  assert.equal(
    scans,
    7,
    "a watched-file event alone invalidates the cached snapshot",
  );
  assert.equal(checks, 7, "a watched-file event checks the repository once");

  await writeFile(targetPath, `\n\n\n\n${original}`, "utf8");
  for (const update of updates) await update([URI.file(targetPath)], []);
  assert.equal(
    (await resolveDefinition(root, reference, index, services))?.line,
    8,
  );
  assert.equal(
    scans,
    8,
    "a document-builder event alone invalidates the cached snapshot",
  );
  assert.equal(
    checks,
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
  let checks = 0;
  const index = new WorkflowRepositoryIndex(services, {
    captureSnapshot: async (directory) => {
      scans += 1;
      return captureRepositorySourceSnapshot(directory);
    },
    check: async (directory, snapshot, specIndexContents) => {
      const checked = await checkRepositoryWithSourceSnapshot(
        directory,
        snapshot,
        undefined,
        specIndexContents === undefined ? {} : { specIndexContents },
      );
      checks += 1;
      if (checks === 1) {
        discoveryStarted.resolve();
        await releaseDiscovery.promise;
      }
      return checked;
    },
  });
  const reference = "@task.RebuildWorkflow.T1A";
  const pending = resolveDefinition(root, reference, index, services);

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
    checks,
    2,
    "the request rechecks instead of returning an in-flight stale model",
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
  let checks = 0;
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
    check: async (directory, snapshot, specIndexContents) => {
      checks += 1;
      return checkRepositoryWithSourceSnapshot(
        directory,
        snapshot,
        undefined,
        specIndexContents === undefined ? {} : { specIndexContents },
      );
    },
  });
  const reference = "@task.RebuildWorkflow.T1A";
  const firstRequest = resolveDefinition(root, reference, index, services);

  await captureStarted.promise;
  const concurrentRequest = resolveDefinition(root, reference, index, services);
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
    checks,
    1,
    "the failed stale load does not check; the retry checks once",
  );
});
