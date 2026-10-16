import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { writeFile } from "./helpers/index-file.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { URI } from "langium";
import type { LangiumServices } from "langium/lsp";

import { repositoryDocumentContext } from "../vscode/workspace-path.js";

test("nested workspace folders resolve paths from the owning workflow/spec.index", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-vscode-nested-root-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow/tasks"), { recursive: true });
  await writeFile(
    join(root, "workflow/spec.index"),
    "specs/Workflow.spec\n",
    "utf8",
  );

  const nestedFolder = join(root, "workflow/tasks");
  const documentUri = URI.file(join(nestedFolder, "P1.task"));
  const services = {
    shared: {
      workspace: {
        WorkspaceManager: {
          workspaceFolders: [{ uri: URI.file(nestedFolder) }],
        },
      },
    },
  } as unknown as LangiumServices;

  assert.deepEqual(await repositoryDocumentContext(services, documentUri), {
    root,
    path: "workflow/tasks/P1.task",
  });
});

test("nested workflow workspace folders recover the repository root when workflow/spec.index is absent", async (t) => {
  const root = await mkdtemp(
    join(tmpdir(), "workflow-vscode-nested-workflow-root-"),
  );
  t.after(async () => rm(root, { recursive: true, force: true }));
  const nestedFolder = join(root, "workflow/tasks");
  await mkdir(nestedFolder, { recursive: true });

  const documentUri = URI.file(join(nestedFolder, "P1.task"));
  const services = {
    shared: {
      workspace: {
        WorkspaceManager: {
          workspaceFolders: [{ uri: URI.file(nestedFolder) }],
        },
      },
    },
  } as unknown as LangiumServices;

  assert.deepEqual(await repositoryDocumentContext(services, documentUri), {
    root,
    path: "workflow/tasks/P1.task",
  });
});

test("the index document belongs to the project above workflow in a nested workspace", async (t) => {
  const outer = await mkdtemp(join(tmpdir(), "workflow-index-nested-project-"));
  t.after(() => rm(outer, { recursive: true, force: true }));
  const root = join(outer, "packages/child");
  await writeFile(join(outer, "workflow/spec.index"), "");
  await writeFile(join(root, "workflow/spec.index"), "");
  const nestedFolder = join(root, "workflow");
  const services = {
    shared: {
      workspace: {
        WorkspaceManager: {
          workspaceFolders: [{ uri: URI.file(nestedFolder) }],
        },
      },
    },
  } as unknown as LangiumServices;
  assert.deepEqual(
    await repositoryDocumentContext(
      services,
      URI.file(join(nestedFolder, "spec.index")),
    ),
    {
      root,
      path: "workflow/spec.index",
    },
  );
});

test("a new index document recovers the project root before the index exists", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-new-index-document-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nestedFolder = join(root, "workflow");
  await mkdir(nestedFolder);
  const services = {
    shared: {
      workspace: {
        WorkspaceManager: {
          workspaceFolders: [{ uri: URI.file(nestedFolder) }],
        },
      },
    },
  } as unknown as LangiumServices;
  assert.deepEqual(
    await repositoryDocumentContext(
      services,
      URI.file(join(nestedFolder, "spec.index")),
    ),
    {
      root,
      path: "workflow/spec.index",
    },
  );
});
