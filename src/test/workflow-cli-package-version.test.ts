import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { test } from "node:test";

import { workflowVersionFromModuleUrl } from "../workflow-cli/context.js";

test("workflow version lookup prefers the extension manifest over a parent manifest", async () => {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "workflow-package-version-"),
  );
  const extensionRoot = join(temporaryRoot, "extension");
  try {
    await mkdir(join(extensionRoot, "dist"), { recursive: true });
    await writeFile(
      join(temporaryRoot, "package.json"),
      JSON.stringify({ version: "9.9.9" }),
    );
    await writeFile(
      join(extensionRoot, "package.json"),
      JSON.stringify({ name: "workflow-language-support", version: "0.1.13" }),
    );

    assert.equal(
      workflowVersionFromModuleUrl(
        pathToFileURL(join(extensionRoot, "dist", "specd-main.js")).href,
      ),
      "0.1.13",
    );
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("workflow version lookup preserves the Node CLI package path", async () => {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "workflow-cli-package-version-"),
  );
  const repositoryRoot = join(temporaryRoot, "repository");
  try {
    await mkdir(join(repositoryRoot, "dist", "workflow-cli"), {
      recursive: true,
    });
    await writeFile(
      join(repositoryRoot, "package.json"),
      JSON.stringify({ version: "0.1.0" }),
    );

    assert.equal(
      workflowVersionFromModuleUrl(
        pathToFileURL(
          join(repositoryRoot, "dist", "workflow-cli", "context.js"),
        ).href,
      ),
      "0.1.0",
    );
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
