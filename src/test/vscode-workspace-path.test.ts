import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { URI } from "langium";
import type { LangiumServices } from "langium/lsp";

import { repositoryDocumentContext } from "../vscode/workspace-path.js";

test("nested workspace folders resolve paths from the owning spec.index", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "workflow-vscode-nested-root-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "workflow/tasks"), { recursive: true });
  await writeFile(join(root, "spec.index"), "specs/Workflow.spec\n", "utf8");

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

test("nested workflow workspace folders recover the repository root when spec.index is absent", async (t) => {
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
