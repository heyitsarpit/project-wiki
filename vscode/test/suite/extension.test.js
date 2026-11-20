import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile as writeFileRaw,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import * as vscode from "vscode";

import { SpecdClient } from "../../../dist/specd-client.js";
import { specdEndpointForRoot } from "../../../dist/specd-endpoint.js";
import { SPEC_D_PROTOCOL_VERSION } from "../../../dist/specd-protocol.js";

async function writeFile(filePath, ...args) {
  return writeFileRaw(filePath, ...args);
}

function definitionUriString(definition) {
  return (
    "targetUri" in definition ? definition.targetUri : definition.uri
  ).toString();
}

const { parseRawGrammar, Registry } = createRequire(import.meta.url)(
  "vscode-textmate",
);
const oniguruma = createRequire(import.meta.url)("vscode-oniguruma");
let transferredRecoveryPidForTeardown;

function grammarPathForScope(extension, scopeName) {
  const grammar = extension.packageJSON.contributes.grammars.find(
    (contribution) => contribution.scopeName === scopeName,
  );
  assert.ok(grammar, `extension contributes ${scopeName}`);
  return path.join(extension.extensionPath, grammar.path);
}

async function createOnigLib(repositoryRoot) {
  const wasm = await readFile(
    path.join(
      repositoryRoot,
      "node_modules/vscode-oniguruma/release/onig.wasm",
    ),
  );
  const wasmBytes = wasm.buffer.slice(
    wasm.byteOffset,
    wasm.byteOffset + wasm.byteLength,
  );
  await oniguruma.loadWASM(wasmBytes);
  return {
    createOnigScanner: oniguruma.createOnigScanner,
    createOnigString: oniguruma.createOnigString,
  };
}

async function hoverAt(document, locator, token = locator) {
  const lineNumber = document
    .getText()
    .split(/\r?\n/)
    .findIndex((line) => line.includes(locator));
  assert.notEqual(lineNumber, -1, `fixture contains ${locator}`);
  const line = document.lineAt(lineNumber);
  const start = line.text.indexOf(token);
  assert.notEqual(start, -1, `fixture line contains ${token}`);
  const hovers = await vscode.commands.executeCommand(
    "vscode.executeHoverProvider",
    document.uri,
    new vscode.Position(lineNumber, start + Math.floor(token.length / 2)),
  );
  assert.ok(
    Array.isArray(hovers) && hovers.length === 1,
    `VS Code returned one hover for ${token}`,
  );
  const hover = hovers[0];
  assert.equal(hover.range.start.line, lineNumber);
  assert.equal(hover.range.start.character, start);
  assert.equal(hover.range.end.line, lineNumber);
  assert.equal(hover.range.end.character, start + token.length);
  return hover.contents
    .map((content) => (typeof content === "string" ? content : content.value))
    .join("\n");
}

async function definitionAt(document, locator, token = locator) {
  const lineNumber = document
    .getText()
    .split(/\r?\n/)
    .findIndex((line) => line.includes(locator));
  assert.notEqual(lineNumber, -1, `fixture contains ${locator}`);
  const line = document.lineAt(lineNumber);
  const start = line.text.indexOf(token);
  assert.notEqual(start, -1, `fixture line contains ${token}`);
  const definitions = await vscode.commands.executeCommand(
    "vscode.executeDefinitionProvider",
    document.uri,
    new vscode.Position(lineNumber, start + Math.floor(token.length / 2)),
  );
  assert.ok(Array.isArray(definitions) && definitions.length === 1);
  const definition = definitions[0];
  const targetRange =
    "targetSelectionRange" in definition
      ? definition.targetSelectionRange
      : definition.range;
  return {
    path: vscode.Uri.parse(definitionUriString(definition)).fsPath,
    range: targetRange,
  };
}

async function waitForDiagnostics(uri, predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const diagnostics = vscode.languages.getDiagnostics(uri);
    if (predicate(diagnostics)) return diagnostics;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`diagnostics did not reach the expected state for ${uri}`);
}

async function waitForProcessExit(pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error?.code === "ESRCH") return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`specd process ${pid} did not exit within ${timeoutMs}ms`);
}

suite("Workflow language support", () => {
  test("normalizes Location and LocationLink URI values", () => {
    const uri = vscode.Uri.file(path.join(process.cwd(), "definition.spec"));
    const expected = uri.toString();

    assert.equal(definitionUriString({ targetUri: uri }), expected);
    assert.equal(definitionUriString({ uri }), expected);
  });

  test("formats Spec, Plan, and Task files through VS Code Format Document", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    await extension.activate();
    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "fixture repository is the active workspace");

    const repositoryRoot = path.resolve(extension.extensionPath, "..");
    const probe = `FormatProvider${Date.now()}`;
    const fixtures = [
      {
        relativePath: `wiki/specs/${probe}.spec`,
        languageId: "code-spec",
        inputPath: "test/fixtures/input/workflow-formatting.spec",
        expectedPath: "test/fixtures/expected/workflow-formatting.spec",
      },
      {
        relativePath: `wiki/plans/${probe}.plan`,
        languageId: "code-plan",
        inputPath: "test/fixtures/workflow/input/plans/WrapWidth.plan",
        expectedPath: "test/fixtures/workflow/expected/plans/WrapWidth.plan",
        replaceWorkflowId: true,
      },
      {
        relativePath: `wiki/tasks/${probe}/P1.task`,
        languageId: "code-task",
        inputPath: "test/fixtures/workflow/input/tasks/WrapWidth/P1.task",
        expectedPath: "test/fixtures/workflow/expected/tasks/WrapWidth/P1.task",
      },
      {
        relativePath: `wiki/tasks/${probe}/epic.task`,
        languageId: "code-task",
        inputPath: "test/fixtures/workflow/input/tasks/WrapWidth/epic.task",
        expectedPath:
          "test/fixtures/workflow/expected/tasks/WrapWidth/epic.task",
        replaceWorkflowId: true,
      },
    ];
    const temporaryUris = fixtures.map(({ relativePath }) =>
      vscode.Uri.joinPath(workspace.uri, relativePath),
    );

    try {
      for (let index = 0; index < fixtures.length; index += 1) {
        const fixture = fixtures[index];
        const uri = temporaryUris[index];
        assert.ok(fixture && uri);
        await vscode.workspace.fs.createDirectory(
          vscode.Uri.file(path.dirname(uri.fsPath)),
        );
        let input = await readFile(
          path.join(repositoryRoot, fixture.inputPath),
          "utf8",
        );
        if (fixture.replaceWorkflowId)
          input = input.replaceAll("WrapWidth", probe);
        await vscode.workspace.fs.writeFile(
          uri,
          new TextEncoder().encode(input),
        );
        const document = await vscode.workspace.openTextDocument(uri);
        assert.equal(document.languageId, fixture.languageId);
        const editor = await vscode.window.showTextDocument(document);
        editor.options = { insertSpaces: true, tabSize: 4 };
        assert.equal(
          vscode.workspace
            .getConfiguration("editor", {
              uri: document.uri,
              languageId: document.languageId,
            })
            .get("defaultFormatter"),
          extension.id,
        );
        const edits = await vscode.commands.executeCommand(
          "vscode.executeFormatDocumentProvider",
          document.uri,
          { insertSpaces: true, tabSize: 4 },
        );
        assert.ok(
          Array.isArray(edits) && edits.length > 0,
          "VS Code resolves the extension's formatting provider",
        );
        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.set(uri, edits);
        assert.equal(await vscode.workspace.applyEdit(workspaceEdit), true);
        let expected = await readFile(
          path.join(repositoryRoot, fixture.expectedPath),
          "utf8",
        );
        if (fixture.replaceWorkflowId)
          expected = expected.replaceAll("WrapWidth", probe);
        let formattedDocument = await vscode.workspace.openTextDocument(uri);
        for (let attempt = 0; attempt < 40; attempt += 1) {
          if (formattedDocument.getText() === expected) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
          formattedDocument = await vscode.workspace.openTextDocument(uri);
        }
        assert.equal(
          formattedDocument.getText(),
          expected,
          `VS Code's formatter canonicalizes ${path.extname(uri.fsPath)} files`,
        );
      }
    } finally {
      await Promise.all(
        temporaryUris
          .map((uri) => rm(uri.fsPath, { force: true }))
          .concat([
            rm(
              vscode.Uri.joinPath(workspace.uri, "workflow", "tasks", probe)
                .fsPath,
              { recursive: true, force: true },
            ),
          ]),
      );
    }
  });

  test("publishes source-range diagnostics and clears them after an unsaved edit", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    await extension.activate();
    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace);
    const uri = vscode.Uri.joinPath(
      workspace.uri,
      `wiki/specs/DiagnosticProbe${Date.now()}.spec`,
    );
    const invalid = [
      "spec DiagnosticProbe",
      "status proposed",
      "basis inferred",
      "location tests",
      "requirements",
      "    R1 Requirement title",
      "        source Observed behavior",
      "        must Preserve source positions",
      "",
    ].join("\n");
    const fixed = [
      ...invalid.trimEnd().split("\n"),
      "coverage",
      "    @R1",
      "        enforced_by the source diagnostic provider",
      "        proven_by [@T1]",
      "tests",
      "    T1 proof",
      "",
    ].join("\n");

    try {
      await vscode.workspace.fs.writeFile(
        uri,
        new TextEncoder().encode(invalid),
      );
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document);
      const initial = await waitForDiagnostics(uri, (diagnostics) =>
        diagnostics.some(({ code }) => code === "REQUIREMENT_COVERAGE_MISSING"),
      );
      const missingCoverage = initial.find(
        ({ code }) => code === "REQUIREMENT_COVERAGE_MISSING",
      );
      assert.equal(missingCoverage.source, "code-spec");
      assert.deepEqual(
        {
          start: {
            line: missingCoverage.range.start.line,
            character: missingCoverage.range.start.character,
          },
          end: {
            line: missingCoverage.range.end.line,
            character: missingCoverage.range.end.character,
          },
        },
        {
          start: { line: 5, character: 0 },
          end: { line: 5, character: invalid.split("\n")[5].length },
        },
      );

      const edit = new vscode.WorkspaceEdit();
      edit.replace(
        uri,
        new vscode.Range(
          document.positionAt(0),
          document.positionAt(document.getText().length),
        ),
        fixed,
      );
      assert.equal(await vscode.workspace.applyEdit(edit), true);
      await waitForDiagnostics(uri, (diagnostics) => diagnostics.length === 0);
    } finally {
      await rm(uri.fsPath, { force: true });
    }
  });

  test("contributes the matching dark Spec Lang Explorer icon for every artifact extension", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    const contributions = extension.packageJSON.contributes.languages;
    const expectedLanguages = [
      { id: "code-spec", extension: ".spec", icon: "spec-dark.svg" },
      { id: "code-plan", extension: ".plan", icon: "plan-dark.svg" },
      { id: "code-task", extension: ".task", icon: "task-dark.svg" },
    ];
    for (const expected of expectedLanguages) {
      const language = contributions.find(({ id }) => id === expected.id);
      assert.ok(language, `extension contributes ${expected.id}`);
      assert.deepEqual(language.extensions, [expected.extension]);
      assert.equal(language.icon.light, language.icon.dark);
      assert.equal(path.basename(language.icon.dark), expected.icon);
      const icon = vscode.Uri.file(
        path.join(extension.extensionPath, language.icon.dark),
      );
      assert.equal(
        (await vscode.workspace.fs.stat(icon)).type,
        vscode.FileType.File,
      );
    }

    const configurationDefaults =
      extension.packageJSON.contributes.configurationDefaults;
    assert.equal(
      Object.hasOwn(configurationDefaults, "workbench.iconTheme"),
      false,
      "installing the extension does not replace the active icon theme",
    );

    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace);
    const iconDocuments = [
      [`SpecLangIconProbe${Date.now()}.spec`, "code-spec"],
      [`SpecLangIconProbe${Date.now()}.plan`, "code-plan"],
      [`SpecLangIconProbe${Date.now()}.task`, "code-task"],
    ].map(([filename, languageId]) => ({
      uri: vscode.Uri.joinPath(workspace.uri, filename),
      languageId,
    }));
    try {
      for (const { uri, languageId } of iconDocuments) {
        await vscode.workspace.fs.writeFile(uri, new Uint8Array());
        const document = await vscode.workspace.openTextDocument(uri);
        assert.equal(document.languageId, languageId);
      }
    } finally {
      await Promise.all(
        iconDocuments.map(({ uri }) => rm(uri.fsPath, { force: true })),
      );
    }
  });

  test("provides resolved-reference and enum hovers through VS Code's Hover API", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    await extension.activate();

    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "fixture repository is the active workspace");
    const task = await vscode.workspace.openTextDocument(
      vscode.Uri.joinPath(
        workspace.uri,
        "wiki/tasks/RebuildWorkflow/P1.task",
      ),
    );
    await vscode.window.showTextDocument(task);

    assert.equal(
      await hoverAt(task, "priority high", "high"),
      [
        "Task priority (least to most urgent)",
        "",
        "`low` → `medium` → `high` → `max`",
      ].join("\n"),
    );
    assert.match(task.getText(), /priority high/);

    const spec = await vscode.workspace.openTextDocument(
      vscode.Uri.joinPath(workspace.uri, "wiki/specs/z/Shared.spec"),
    );
    await vscode.window.showTextDocument(spec);
    assert.ok(
      (await hoverAt(spec, "@R2")).includes(
        "when a preflight failure reaches the claim decision while the lease is idle, reject without cleanup or retirement and allow a later attempt",
      ),
      "bare local spec reference resolves to authored target content",
    );
    assert.ok(
      (await hoverAt(spec, "@spec.AlphaSpec.R1")).includes(
        "constructing a lease or its disposal program starts no preflight, cleanup, or retirement work",
      ),
      "qualified spec reference resolves to authored target content",
    );
    assert.ok(
      (await hoverAt(task, "@plan.RebuildWorkflow.O1")).includes(
        "O1 Stable IDs resolve to declarations.",
      ),
      "qualified plan reference resolves to authored target content",
    );
    assert.ok(
      (await hoverAt(task, "@T1B")).includes(
        "Local task target authored content.",
      ),
      "bare local task reference resolves to authored target content",
    );

    const group = "@task.RebuildWorkflow.{T1A,T1B}";
    const taskPath = path.join(
      workspace.uri.fsPath,
      "wiki/tasks/RebuildWorkflow/P1.task",
    );
    for (const [member, content] of [
      ["T1A", "Define stable task identity"],
      ["T1B", "Local task target authored content."],
    ]) {
      assert.ok(
        (await hoverAt(task, group, member)).includes(content),
        `brace-group hover for ${member} contains its authored target content`,
      );
      const definition = await definitionAt(task, group, member);
      assert.equal(definition.path, taskPath);
      const targetLine = task
        .getText()
        .split(/\r?\n/)
        .findIndex((line) => line.trim() === member);
      assert.notEqual(targetLine, -1, `fixture declares ${member}`);
      const targetStart = task.lineAt(targetLine).text.indexOf(member);
      assert.equal(definition.range.start.line, targetLine);
      assert.equal(definition.range.start.character, targetStart);
      assert.equal(definition.range.end.line, targetLine);
      assert.equal(definition.range.end.character, targetStart + member.length);
    }

    const planGroup = "@plan.RebuildWorkflow.{D1,C1}";
    const planPath = path.join(
      workspace.uri.fsPath,
      "wiki/plans/RebuildWorkflow.plan",
    );
    const plan = await vscode.workspace.openTextDocument(planPath);
    for (const [member, content] of [
      ["D1", "D1 Keep decision links addressable."],
      ["C1", "C1 Keep constraint links addressable."],
    ]) {
      const hover = await hoverAt(task, planGroup, member);
      assert.ok(
        hover.includes(content),
        `Plan brace-group hover for ${member} contains its authored target content`,
      );
      assert.ok(
        hover.includes(`${member} content is available on hover.`),
        `Plan brace-group hover for ${member} contains its nested authored content`,
      );
      const definition = await definitionAt(task, planGroup, member);
      assert.equal(definition.path, planPath);
      const targetLine = plan
        .getText()
        .split(/\r?\n/)
        .findIndex((line) => line.trim().startsWith(`${member} `));
      assert.notEqual(targetLine, -1, `plan declares ${member}`);
      const targetStart = plan.lineAt(targetLine).text.indexOf(member);
      assert.equal(definition.range.start.line, targetLine);
      assert.equal(definition.range.start.character, targetStart);
      assert.equal(definition.range.end.line, targetLine);
      assert.equal(definition.range.end.character, targetStart + member.length);
    }

    assert.ok(
      (await hoverAt(task, "@task.OtherWorkflow.T1")).includes(
        "Qualified task target authored content.",
      ),
      "qualified task reference resolves to authored target content",
    );

    assert.equal(
      await hoverAt(task, "status open", "open"),
      [
        "Task status values",
        "",
        "- `draft` — being prepared",
        "- `open` — not started, readiness depends on dependencies",
        "- `in_progress` — active",
        "- `review` — awaiting review",
        "- `done` — complete",
        "- `tombstone` — deleted but retained for references/cleanup",
      ].join("\n"),
    );
    assert.equal(
      await hoverAt(spec, "proposed"),
      [
        "Spec status values",
        "",
        "- `proposed` — under consideration",
        "- `accepted` — adopted/current",
        "- `superseded` — replaced by a newer spec",
      ].join("\n"),
    );
  });

  test("navigates actual P2 T3C multiline and T4 inline blocked_by references", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension, "extension is installed in the Extension Host");
    await extension.activate();

    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "fixture repository is the active workspace");
    const repositoryRoot = path.resolve(extension.extensionPath, "..");
    const fixtureRoot = path.join(repositoryRoot, "design/workflow-exercise");
    const temporaryRoot = await mkdtemp(
      path.join(workspace.uri.fsPath, ".workflow-t3c-extension-host-"),
    );
    await cp(fixtureRoot, temporaryRoot, { recursive: true });

    const p1Path = path.join(
      temporaryRoot,
      "wiki/tasks/WorkflowSystem/P1.task",
    );
    const p2Path = path.join(
      temporaryRoot,
      "wiki/tasks/WorkflowSystem/P2.task",
    );

    try {
      const p2 = await vscode.workspace.openTextDocument(p2Path);
      assert.equal(p2.languageId, "code-task");
      await vscode.window.showTextDocument(p2);
      const p1 = await vscode.workspace.openTextDocument(p1Path);

      const blockedByPosition = (document, taskId, token) => {
        const lines = document.getText().split(/\r?\n/);
        const taskLine = lines.findIndex((line) => line.trim() === taskId);
        assert.notEqual(taskLine, -1, `${taskId} exists in the copied P2.task`);
        const fieldLine = lines.findIndex(
          (line, index) => index > taskLine && /^\s+blocked_by\s+/.test(line),
        );
        assert.notEqual(fieldLine, -1, `${taskId} has blocked_by`);
        const endLine = lines[fieldLine].includes("]")
          ? fieldLine
          : lines.findIndex(
              (line, index) => index > fieldLine && line.includes("]"),
            );
        assert.notEqual(endLine, -1, `${taskId} blocked_by closes`);
        const line = lines.findIndex(
          (candidate, index) =>
            index >= fieldLine && index <= endLine && candidate.includes(token),
        );
        assert.notEqual(line, -1, `${taskId} blocked_by contains ${token}`);
        const character = lines[line].indexOf(token);
        return {
          position: new vscode.Position(
            line,
            character + Math.floor(token.length / 2),
          ),
          range: {
            start: { line, character },
            end: { line, character: character + token.length },
          },
        };
      };

      const assertNavigation = async (
        sourceDocument,
        sourceTaskId,
        reference,
        targetDocument,
        targetTaskId,
        targetPath,
        expectedHoverText,
      ) => {
        const origin = blockedByPosition(
          sourceDocument,
          sourceTaskId,
          reference,
        );
        const hovers = await vscode.commands.executeCommand(
          "vscode.executeHoverProvider",
          sourceDocument.uri,
          origin.position,
        );
        assert.ok(Array.isArray(hovers) && hovers.length === 1);
        const hover = hovers[0];
        assert.deepEqual(
          {
            start: {
              line: hover.range.start.line,
              character: hover.range.start.character,
            },
            end: {
              line: hover.range.end.line,
              character: hover.range.end.character,
            },
          },
          origin.range,
          `${sourceTaskId} hover retains the authored reference range`,
        );
        const hoverText = hover.contents
          .map((content) =>
            typeof content === "string" ? content : content.value,
          )
          .join("\n");
        assert.ok(
          hoverText.includes(expectedHoverText),
          `${reference} hover resolves ${targetTaskId}`,
        );

        let definitions;
        for (let attempt = 0; attempt < 40; attempt += 1) {
          definitions = await vscode.commands.executeCommand(
            "vscode.executeDefinitionProvider",
            sourceDocument.uri,
            origin.position,
          );
          if (Array.isArray(definitions) && definitions.length === 1) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.ok(
          Array.isArray(definitions) && definitions.length === 1,
          `${reference} has one VS Code definition`,
        );
        const definition = definitions[0];
        const targetRange =
          "targetSelectionRange" in definition
            ? definition.targetSelectionRange
            : definition.range;
        assert.equal(
          definitionUriString(definition),
          vscode.Uri.file(targetPath).toString(),
        );
        const targetLine = targetDocument
          .getText()
          .split(/\r?\n/)
          .findIndex((line) => line.trim() === targetTaskId);
        assert.notEqual(
          targetLine,
          -1,
          `${targetTaskId} is declared in its target`,
        );
        const targetStart = targetDocument
          .lineAt(targetLine)
          .text.indexOf(targetTaskId);
        assert.deepEqual(
          {
            start: {
              line: targetRange.start.line,
              character: targetRange.start.character,
            },
            end: {
              line: targetRange.end.line,
              character: targetRange.end.character,
            },
          },
          {
            start: { line: targetLine, character: targetStart },
            end: {
              line: targetLine,
              character: targetStart + targetTaskId.length,
            },
          },
          `${reference} definition selects the target declaration`,
        );
      };

      await assertNavigation(
        p2,
        "T3C",
        "@task.WorkflowSystem.T2C",
        p1,
        "T2C",
        p1Path,
        "Harden semantic admission",
      );
      await assertNavigation(
        p2,
        "T4",
        "@T3",
        p2,
        "T3",
        p2Path,
        "Implement the first `workflow` routes",
      );
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });

  test("a workflow .log has definition, hover and diagnostics, and is claimed only as a workflow log", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    await extension.activate();
    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace);
    const logPath = path.join(
      workspace.uri.fsPath,
      "wiki/tasks/RebuildWorkflow/RebuildWorkflow.log",
    );
    const source = [
      "log RebuildWorkflow",
      "",
      "note 2026-11-15T10:00:00Z",
      "    Opened @epic.RebuildWorkflow and code:src/planned.ts?.",
      "",
      "note 2026-11-15T11:00:00Z",
      "    one",
      "    two",
      "    three",
      "    four",
      "",
    ].join("\n");
    await writeFile(logPath, source);
    try {
      const document = await vscode.workspace.openTextDocument(logPath);
      assert.equal(document.languageId, "code-log");
      await vscode.window.showTextDocument(document);
      const character = document.lineAt(3).text.indexOf("@epic.") + 4;
      const definitions = await vscode.commands.executeCommand(
        "vscode.executeDefinitionProvider",
        document.uri,
        new vscode.Position(3, character),
      );
      assert.ok(Array.isArray(definitions) && definitions.length === 1);
      assert.match(
        definitionUriString(definitions[0]),
        /wiki\/tasks\/RebuildWorkflow\/epic\.task$/,
      );
      const hovers = await vscode.commands.executeCommand(
        "vscode.executeHoverProvider",
        document.uri,
        new vscode.Position(3, character),
      );
      assert.ok(Array.isArray(hovers) && hovers.length >= 1);
      const diagnostics = await waitForDiagnostics(document.uri, (found) =>
        found.some(({ code }) => String(code?.value ?? code) === "LOG_BODY_LINES"),
      );
      assert.ok(diagnostics.length >= 1);

      const other = path.join(workspace.uri.fsPath, "unrelated.log");
      await writeFile(other, "2026-11-15 12:00 started\n");
      try {
        const unrelated = await vscode.workspace.openTextDocument(other);
        assert.notEqual(unrelated.languageId, "code-log");
      } finally {
        await rm(other, { force: true });
      }
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await rm(logPath, { force: true });
    }
  });

  test("activates and navigates a discovered @spec reference to its declaration", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(
      extension,
      "extension is installed in the Extension Development Host",
    );
    await extension.activate();

    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "fixture repository is the active workspace");
    const documentPath = path.join(workspace.uri.fsPath, "wiki/specs/z/Shared.spec");
    const document = await vscode.workspace.openTextDocument(documentPath);
    assert.equal(document.languageId, "code-spec");
    await vscode.window.showTextDocument(document);

    const referenceLine = document.lineAt(
      document
        .getText()
        .split(/\r?\n/)
        .findIndex((line) => line.includes("@spec.AlphaSpec.R1")),
    );
    const referenceCharacter =
      referenceLine.text.indexOf("@spec.AlphaSpec.R1") + 10;
    const definitions = await vscode.commands.executeCommand(
      "vscode.executeDefinitionProvider",
      document.uri,
      new vscode.Position(referenceLine.lineNumber, referenceCharacter),
    );

    assert.ok(Array.isArray(definitions) && definitions.length === 1);
    const definition = definitions[0];
    const targetUri = definitionUriString(definition);
    const targetRange =
      "targetSelectionRange" in definition
        ? definition.targetSelectionRange
        : definition.range;
    assert.equal(
      targetUri,
      vscode.Uri.file(
        path.join(workspace.uri.fsPath, "wiki/specs/a/Shared.spec"),
      ).toString(),
    );
    assert.equal(targetRange.start.line, 17);
    assert.equal(targetRange.start.character, 4);
    assert.equal(targetRange.end.character, 6);
  });

  test("restarts an exited owned daemon, resyncs buffers, and serves another session", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    const testApi = await extension.activate();
    assert.ok(testApi?.reconnectSpecdForTesting);

    const repositoryRoot = path.resolve(extension.extensionPath, "..");
    const scratchRoot = await mkdtemp(
      path.join(repositoryRoot, "test/fixtures/scratch-session-recovery-"),
    );
    let secondSession;
    const sourceUri = vscode.Uri.file(
      path.join(scratchRoot, "wiki/specs/z/Shared.spec"),
    );
    const reference = "@spec.AlphaSpec.R1";

    try {
      await mkdir(path.join(scratchRoot, "wiki/specs/a"), { recursive: true });
      await mkdir(path.join(scratchRoot, "wiki/specs/z"), { recursive: true });
      await Promise.all([
        cp(
          path.join(
            repositoryRoot,
            "test/fixtures/vscode/input/repository/wiki/specs/a/Shared.spec",
          ),
          path.join(scratchRoot, "wiki/specs/a/Shared.spec"),
        ),
        cp(
          path.join(
            repositoryRoot,
            "test/fixtures/vscode/input/repository/wiki/specs/z/Shared.spec",
          ),
          path.join(scratchRoot, "wiki/specs/z/Shared.spec"),
        ),
      ]);

      const source = await vscode.workspace.openTextDocument(sourceUri);
      await vscode.window.showTextDocument(source);
      const referenceLineNumber = source
        .getText()
        .split(/\r?\n/)
        .findIndex((line) => line.includes(reference));
      assert.notEqual(referenceLineNumber, -1);
      const referenceLine = source.lineAt(referenceLineNumber);
      const position = new vscode.Position(
        referenceLineNumber,
        referenceLine.text.indexOf(reference) + 10,
      );
      const queryDefinition = () =>
        vscode.commands.executeCommand(
          "vscode.executeDefinitionProvider",
          source.uri,
          position,
        );
      const initialDefinitions = await queryDefinition();
      assert.ok(
        Array.isArray(initialDefinitions) && initialDefinitions.length === 1,
      );

      secondSession = await SpecdClient.connect(scratchRoot);
      const originalHealth = await secondSession.health();
      assert.notEqual(originalHealth.pid, process.pid);

      const restartStarted = Date.now();
      process.kill(originalHealth.pid, "SIGTERM");
      await waitForProcessExit(originalHealth.pid);

      let ownerRecovered = false;
      for (let attempt = 0; attempt < 80; attempt += 1) {
        try {
          await testApi.reconnectSpecdForTesting(source);
          ownerRecovered = true;
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }
      assert.ok(
        Date.now() - restartStarted < 5_000,
        "the owning adapter restarts specd within a bounded interval",
      );
      assert.ok(
        ownerRecovered,
        "the owning adapter reconnects after the child exits",
      );
      assert.equal(
        (await queryDefinition())?.length ?? 0,
        initialDefinitions.length,
        "definitions survive the restart",
      );
      const replacementHealth = await secondSession.health();
      assert.equal(
        replacementHealth.ready,
        true,
        "a second connected session reconnects to the replacement daemon",
      );
      assert.notEqual(
        replacementHealth.pid,
        originalHealth.pid,
        "the adapter started a replacement daemon after the owned child exited",
      );
      const secondDefinition = await secondSession.editorDefinition({
        path: "wiki/specs/z/Shared.spec",
        position: { line: referenceLineNumber, character: position.character },
      });
      assert.equal(
        secondDefinition?.target.path,
        "wiki/specs/a/Shared.spec",
        "the second session resolves the same target after restart",
      );
    } finally {
      await secondSession?.close();
      await rm(scratchRoot, { recursive: true, force: true });
    }
  });

  test("syncs only the requested open document before a provider request", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    const testApi = await extension.activate();
    assert.ok(testApi?.takeDocumentSyncTraceForTesting);
    const repositoryRoot = path.resolve(extension.extensionPath, "..");
    const scratchRoot = await mkdtemp(
      path.join(repositoryRoot, "test/fixtures/scratch-provider-sync-scope-"),
    );
    const sourceUri = vscode.Uri.file(
      path.join(scratchRoot, "wiki/specs/z/Shared.spec"),
    );
    const otherUri = vscode.Uri.file(
      path.join(scratchRoot, "wiki/specs/a/Shared.spec"),
    );

    try {
      await mkdir(path.dirname(sourceUri.fsPath), { recursive: true });
      await mkdir(path.dirname(otherUri.fsPath), { recursive: true });
      await Promise.all([
        cp(
          path.join(
            repositoryRoot,
            "test/fixtures/vscode/input/repository/wiki/specs/a/Shared.spec",
          ),
          otherUri.fsPath,
        ),
        cp(
          path.join(
            repositoryRoot,
            "test/fixtures/vscode/input/repository/wiki/specs/z/Shared.spec",
          ),
          sourceUri.fsPath,
        ),
      ]);
      const [source, other] = await Promise.all([
        vscode.workspace.openTextDocument(sourceUri),
        vscode.workspace.openTextDocument(otherUri),
      ]);
      await vscode.window.showTextDocument(source);

      testApi.resetDocumentSyncTraceForTesting();
      await hoverAt(source, "@spec.AlphaSpec.R1");
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(
        testApi.takeDocumentSyncTraceForTesting(),
        [],
        "sync tracing stays disabled until a focused regression opts in",
      );

      testApi.enableDocumentSyncTraceForTesting();
      await hoverAt(source, "@spec.AlphaSpec.R1");
      await new Promise((resolve) => setTimeout(resolve, 50));
      testApi.resetDocumentSyncTraceForTesting();

      await hoverAt(source, "@spec.AlphaSpec.R1");

      const providerTrace = testApi.takeDocumentSyncTraceForTesting();
      assert.deepEqual(
        providerTrace
          .filter(
            ({ kind, reason }) => kind === "attempt" && reason === "provider",
          )
          .map(({ kind, path, reason }) => ({ kind, path, reason })),
        [
          {
            kind: "attempt",
            path: "wiki/specs/z/Shared.spec",
            reason: "provider",
          },
        ],
        "a warm provider request does not replay unrelated open buffers",
      );
      assert.deepEqual(
        providerTrace.filter(
          ({ kind, reason }) => kind === "rpc" && reason === "provider",
        ),
        [],
        "an unchanged provider request sends no editor/open or editor/change notification",
      );

      const openingUri = vscode.Uri.file(
        path.join(scratchRoot, "wiki/specs/c/Shared.spec"),
      );
      await mkdir(path.dirname(openingUri.fsPath), { recursive: true });
      await cp(otherUri.fsPath, openingUri.fsPath);
      testApi.resetDocumentSyncTraceForTesting();
      await vscode.workspace.openTextDocument(openingUri);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const openTrace = testApi
        .takeDocumentSyncTraceForTesting()
        .filter(({ reason }) => reason === "open-event")
        .map(({ kind, path, reason, method }) => ({
          kind,
          path,
          reason,
          ...(method === undefined ? {} : { method }),
        }));
      assert.deepEqual(openTrace, [
        { kind: "attempt", path: "wiki/specs/c/Shared.spec", reason: "open-event" },
        {
          kind: "rpc",
          path: "wiki/specs/c/Shared.spec",
          reason: "open-event",
          method: "editor/open",
        },
      ]);

      testApi.resetDocumentSyncTraceForTesting();
      const edit = new vscode.WorkspaceEdit();
      edit.insert(other.uri, other.positionAt(other.getText().length), " ");
      assert.equal(await vscode.workspace.applyEdit(edit), true);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const changeTrace = testApi
        .takeDocumentSyncTraceForTesting()
        .filter(({ reason }) => reason === "change-event");
      const changeAttempts = changeTrace.filter(
        ({ kind }) => kind === "attempt",
      );
      const changeRpcs = changeTrace.filter(({ kind }) => kind === "rpc");
      assert.equal(changeRpcs.length, 1);
      assert.equal(changeRpcs[0].path, "wiki/specs/a/Shared.spec");
      assert.equal(changeRpcs[0].reason, "change-event");
      assert.equal(changeRpcs[0].method, "editor/change");
      assert.equal(changeRpcs[0].version, other.version);
      assert.deepEqual(
        [...new Set(changeTrace.map(({ path }) => path))],
        ["wiki/specs/a/Shared.spec"],
        "a changed document event does not sync other open buffers",
      );
      assert.ok(changeAttempts.length > 0);
      assert.ok(changeAttempts.every(({ eventId }) => eventId !== undefined));
      assert.equal(changeAttempts.length, 1);
      assert.equal(
        changeAttempts.length,
        new Set(changeAttempts.map(({ eventId }) => eventId)).size,
        "the content change produces one buffer sync attempt",
      );
      assert.deepEqual(
        changeAttempts.map(({ changeCount }) => changeCount),
        [1],
        "metadata-only change events do not trigger document synchronization",
      );
      assert.ok(
        changeAttempts.some(({ eventId }) => eventId === changeRpcs[0].eventId),
        "the sync notification belongs to a traced VS Code change event",
      );
    } finally {
      await rm(scratchRoot, { recursive: true, force: true });
    }
  });

  test("handles a live v1 daemon and recovers after it closes", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    const testApi = await extension.activate();
    assert.ok(testApi?.reconnectSpecdForTesting);
    const repositoryRoot = path.resolve(extension.extensionPath, "..");
    const scratchRoot = await mkdtemp(
      path.join(repositoryRoot, "test/fixtures/scratch-legacy-daemon-"),
    );
    const endpoint = await specdEndpointForRoot(scratchRoot);
    const canonicalRoot = await realpath(scratchRoot);
    const legacySockets = [];
    let initializeRequests = 0;
    let shutdownRequests = 0;
    let legacyClosed = false;
    const legacy = createServer((socket) => {
      legacySockets.push(socket);
      let content = "";
      socket.on("data", (chunk) => {
        content += chunk.toString("utf8");
        let newline = content.indexOf("\n");
        while (newline >= 0) {
          const request = JSON.parse(content.slice(0, newline));
          content = content.slice(newline + 1);
          if (request.method === "initialize") {
            initializeRequests += 1;
            const workspaceVersion = 1;
            socket.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: request.id,
                protocolVersion: SPEC_D_PROTOCOL_VERSION,
                workspaceVersion,
                result: {
                  workspaceVersion,
                  data: {
                    protocolVersion: SPEC_D_PROTOCOL_VERSION,
                    root: canonicalRoot,
                    methods: ["check", "health"],
                  },
                },
              })}\n`,
            );
          } else {
            if (request.method === "shutdown") shutdownRequests += 1;
            socket.write(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: request.id,
                protocolVersion: SPEC_D_PROTOCOL_VERSION,
                workspaceVersion: 1,
                result: { accepted: true },
              })}\n`,
            );
          }
          newline = content.indexOf("\n");
        }
      });
    });

    await mkdir(path.join(scratchRoot, "wiki/specs/a"), { recursive: true });
    await mkdir(path.join(scratchRoot, "wiki/specs/z"), { recursive: true });
    await Promise.all([
      cp(
        path.join(
          repositoryRoot,
          "test/fixtures/vscode/input/repository/wiki/specs/a/Shared.spec",
        ),
        path.join(scratchRoot, "wiki/specs/a/Shared.spec"),
      ),
      cp(
        path.join(
          repositoryRoot,
          "test/fixtures/vscode/input/repository/wiki/specs/z/Shared.spec",
        ),
        path.join(scratchRoot, "wiki/specs/z/Shared.spec"),
      ),
    ]);
    await new Promise((resolve, reject) => {
      legacy.once("error", reject);
      legacy.listen(endpoint, resolve);
    });

    try {
      const source = await vscode.workspace.openTextDocument(
        vscode.Uri.file(path.join(scratchRoot, "wiki/specs/z/Shared.spec")),
      );
      let compatibilityError;
      try {
        await testApi.reconnectSpecdForTesting(source);
      } catch (error) {
        compatibilityError = error;
      }

      assert.ok(
        legacy.listening,
        "the extension leaves the legacy daemon running",
      );
      assert.ok(
        initializeRequests >= 1,
        "the extension probes the live v1 daemon",
      );
      assert.equal(
        shutdownRequests,
        0,
        "the extension never shuts down an unowned daemon",
      );
      assert.equal(
        String(compatibilityError).includes("editor RPC methods"),
        true,
        "the extension rejects the live daemon with a capability error",
      );
      let blockedDefinitions;
      let providerError;
      try {
        blockedDefinitions = await vscode.commands.executeCommand(
          "vscode.executeDefinitionProvider",
          source.uri,
          new vscode.Position(11, 26),
        );
      } catch (error) {
        providerError = error;
      }
      assert.ok(
        providerError || !blockedDefinitions || blockedDefinitions.length === 0,
        "the extension does not invoke unsupported methods on the legacy daemon",
      );
      for (const socket of legacySockets) socket.destroy();
      await new Promise((resolve) => legacy.close(resolve));
      legacyClosed = true;
      const definition = await definitionAt(source, "@spec.AlphaSpec.R1");
      assert.equal(
        definition?.path,
        path.join(scratchRoot, "wiki/specs/a/Shared.spec"),
        "the next request starts a compatible daemon after the legacy one closes",
      );
    } finally {
      if (!legacyClosed) {
        for (const socket of legacySockets) socket.destroy();
        await new Promise((resolve) => legacy.close(resolve));
      }
      await rm(scratchRoot, { recursive: true, force: true });
    }
  });

  test("navigates local references from their shared analysis and exact targets", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(
      extension,
      "extension is installed in the Extension Development Host",
    );
    await extension.activate();

    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "fixture repository is the active workspace");
    const root = workspace.uri;
    const taskUri = vscode.Uri.joinPath(
      root,
      "wiki/tasks/RebuildWorkflow/P9.task",
    );
    const planUri = vscode.Uri.joinPath(
      root,
      "wiki/plans/NavigationPlan.plan",
    );
    const specUri = vscode.Uri.joinPath(root, "wiki/specs/m/LocalNavigation.spec");
    const specDirectoryUri = vscode.Uri.joinPath(root, "wiki/specs/m");
    const taskSource = [
      "phase P9",
      "    title Local navigation",
      "    tasks",
      "        T1",
      "            title Local target",
      "            status open",
      "            priority low",
      "        T2",
      "            title Reference source",
      "            status open",
      "            priority low",
      "            parent [@T1]",
      "            blocked_by [@T1A, @task.RebuildWorkflow.T1]",
      "            derives_from [@plan.NavigationPlan.D2]",
      "",
    ].join("\n");
    const planSource = [
      "plan NavigationPlan",
      "    title Navigation target",
      "    status active",
      "    goal",
      "        Provide an exact declaration target.",
      "    decisions",
      "        D2  Retain exact identifier ranges",
      "",
    ].join("\n");
    const specSource = [
      "spec LocalNavigation",
      "status proposed",
      "basis inferred",
      "location tests",
      "requirements",
      "    R1 First requirement",
      "        source first evidence",
      "        must preserve the first behavior",
      "    R2 Second requirement",
      "        source second evidence",
      "        must supersede the first requirement",
      "        supersedes [@R1]",
      "",
      "tests",
      "    T1  Local test target",
      "",
      "coverage",
      "    @R1",
      "        enforced_by executeWorkflowQuery and checkRepositoryWithDiscovery",
      "        proven_by [@T1]",
      "",
    ].join("\n");

    try {
      await vscode.workspace.fs.createDirectory(specDirectoryUri);
      await vscode.workspace.fs.writeFile(
        taskUri,
        new TextEncoder().encode(taskSource),
      );
      await vscode.workspace.fs.writeFile(
        planUri,
        new TextEncoder().encode(planSource),
      );
      await vscode.workspace.fs.writeFile(
        specUri,
        new TextEncoder().encode(specSource),
      );
      const taskDocument = await vscode.workspace.openTextDocument(taskUri);
      const specDocument = await vscode.workspace.openTextDocument(specUri);
      await vscode.window.showTextDocument(taskDocument);

      const positionFor = (document, lineText, reference, offset = 0) => {
        const lines = document.getText().split(/\r?\n/);
        const line = lines.findIndex((value) => value.includes(lineText));
        assert.ok(line >= 0, `expected source line containing ${lineText}`);
        const character = lines[line].indexOf(reference);
        assert.ok(character >= 0, `expected reference ${reference}`);
        return new vscode.Position(line, character + offset);
      };
      const assertDefinition = async (
        document,
        lineText,
        reference,
        offset,
        targetUri,
        targetLine,
        startCharacter,
        endCharacter,
      ) => {
        let definitions;
        for (let attempt = 0; attempt < 40; attempt += 1) {
          definitions = await vscode.commands.executeCommand(
            "vscode.executeDefinitionProvider",
            document.uri,
            positionFor(document, lineText, reference, offset),
          );
          if (Array.isArray(definitions) && definitions.length === 1) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert.ok(Array.isArray(definitions) && definitions.length === 1);
        const definition = definitions[0];
        const actualUri = definitionUriString(definition);
        const actualRange =
          "targetSelectionRange" in definition
            ? definition.targetSelectionRange
            : definition.range;
        assert.equal(actualUri, targetUri.toString());
        assert.equal(actualRange.start.line, targetLine);
        assert.equal(actualRange.start.character, startCharacter);
        assert.equal(actualRange.end.line, targetLine);
        assert.equal(actualRange.end.character, endCharacter);
      };

      for (let offset = 0; offset < "@T1".length; offset += 1) {
        await assertDefinition(
          taskDocument,
          "parent [@T1]",
          "@T1",
          offset,
          taskUri,
          3,
          8,
          10,
        );
      }
      await assertDefinition(
        taskDocument,
        "blocked_by [@T1A",
        "@task.RebuildWorkflow.T1",
        0,
        taskUri,
        3,
        8,
        10,
      );
      const unresolvedLocal = await vscode.commands.executeCommand(
        "vscode.executeDefinitionProvider",
        taskDocument.uri,
        positionFor(taskDocument, "blocked_by [@T1A", "@T1A"),
      );
      assert.ok(
        !unresolvedLocal || unresolvedLocal.length === 0,
        "bare @T1A must not jump to the declaration in P1.task",
      );

      const planReference = "@plan.NavigationPlan.D2";
      for (let offset = 0; offset < planReference.length; offset += 1) {
        await assertDefinition(
          taskDocument,
          "derives_from",
          planReference,
          offset,
          planUri,
          6,
          8,
          10,
        );
      }
      for (let offset = 0; offset < "@R1".length; offset += 1) {
        await assertDefinition(
          specDocument,
          "supersedes [@R1]",
          "@R1",
          offset,
          specUri,
          5,
          4,
          6,
        );
      }
      for (let offset = 0; offset < "@R1".length; offset += 1) {
        await assertDefinition(
          specDocument,
          "    @R1",
          "@R1",
          offset,
          specUri,
          5,
          4,
          6,
        );
      }
      for (let offset = 0; offset < "@T1".length; offset += 1) {
        await assertDefinition(
          specDocument,
          "proven_by [@T1]",
          "@T1",
          offset,
          specUri,
          14,
          4,
          6,
        );
      }
    } finally {
      await Promise.allSettled([
        vscode.workspace.fs.delete(taskUri, { useTrash: false }),
        vscode.workspace.fs.delete(planUri, { useTrash: false }),
        vscode.workspace.fs.delete(specUri, { useTrash: false }),
      ]);
      await vscode.workspace.fs.delete(specDirectoryUri, {
        recursive: true,
        useTrash: false,
      });
    }
  });

  test("resolves references from Specs and Tasks in workflow-exercise", async function () {
    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "the workflow-exercise workspace is active");
    if (path.basename(workspace.uri.fsPath) !== "workflow-exercise")
      this.skip();

    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    const extensionApi = await extension.activate();

    const temporaryRoot = await mkdtemp(
      path.join(tmpdir(), "workflow-vscode-reference-package-"),
    );
    const repositoryRoot = path.join(temporaryRoot, "workflow-exercise");
    await cp(workspace.uri.fsPath, repositoryRoot, { recursive: true });

    try {
      const spec = await vscode.workspace.openTextDocument(
        path.join(repositoryRoot, "wiki/specs/CheckedRepositorySnapshot.spec"),
      );
      await vscode.window.showTextDocument(spec);
      const specReference = "@plan.WorkflowSystem.O3";
      const specHover = await hoverAt(spec, specReference);
      assert.ok(
        specHover.includes(
          "Repository reads answer graph questions from one complete checked view.",
        ),
        `a Spec reference hovers the authored Plan outcome; got: ${specHover}`,
      );
      const client = await SpecdClient.connect(repositoryRoot);
      try {
        const health = await client.health();
        assert.equal(health.ready, true, "the specd daemon is ready");
      } finally {
        await client.close();
      }
      const specDefinition = await definitionAt(spec, specReference);
      assert.equal(
        specDefinition.path,
        await realpath(
          path.join(repositoryRoot, "wiki/plans/WorkflowSystem.plan"),
        ),
      );
      const plan = await vscode.workspace.openTextDocument(specDefinition.path);
      assert.equal(
        plan
          .lineAt(specDefinition.range.start.line)
          .text.slice(
            specDefinition.range.start.character,
            specDefinition.range.end.character,
          ),
        "O3",
        "the definition range selects the Plan declaration",
      );

      const task = await vscode.workspace.openTextDocument(
        path.join(repositoryRoot, "wiki/tasks/WorkflowSystem/P3.task"),
      );
      await vscode.window.showTextDocument(task);
      const taskReference = "@task.WorkflowSystem.T2";
      const taskHover = await hoverAt(task, taskReference);
      assert.ok(
        taskHover.includes("Add repository discovery and repair."),
        "a Task reference hovers the authored cross-phase task",
      );
      const taskDefinition = await definitionAt(task, taskReference);
      assert.equal(
        taskDefinition.path,
        await realpath(
          path.join(repositoryRoot, "wiki/tasks/WorkflowSystem/P1.task"),
        ),
      );
      const targetTask = await vscode.workspace.openTextDocument(
        taskDefinition.path,
      );
      assert.equal(
        targetTask
          .lineAt(taskDefinition.range.start.line)
          .text.slice(
            taskDefinition.range.start.character,
            taskDefinition.range.end.character,
          ),
        "T2",
        "the definition range selects the cross-phase Task declaration",
      );
    } finally {
      if (
        extensionApi &&
        typeof extensionApi.stopSpecdForTesting === "function"
      )
        await extensionApi.stopSpecdForTesting();
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });

  test("scopes inline code in description prose like VS Code's Markdown grammar", async () => {
    const workflowExtension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(workflowExtension);
    const markdownExtension = vscode.extensions.all.find((extension) =>
      extension.packageJSON.contributes?.grammars?.some(
        ({ scopeName }) => scopeName === "text.html.markdown",
      ),
    );
    assert.ok(markdownExtension, "the built-in Markdown grammar is installed");

    const repositoryRoot = path.resolve(workflowExtension.extensionPath, "..");
    const workflowGrammarPath = grammarPathForScope(
      workflowExtension,
      "source.workflow-artifact",
    );
    const markdownGrammarPath = grammarPathForScope(
      markdownExtension,
      "text.html.markdown",
    );
    const workflowGrammar = parseRawGrammar(
      await readFile(workflowGrammarPath, "utf8"),
      workflowGrammarPath,
    );
    const markdownGrammar = parseRawGrammar(
      await readFile(markdownGrammarPath, "utf8"),
      markdownGrammarPath,
    );
    const registry = new Registry({
      onigLib: createOnigLib(repositoryRoot),
      loadGrammar: async (scopeName) => {
        if (scopeName === "source.workflow-artifact") return workflowGrammar;
        if (scopeName === "text.html.markdown") return markdownGrammar;
        return null;
      },
    });

    try {
      const grammar = await registry.loadGrammar("source.workflow-artifact");
      assert.ok(grammar);
      const formattedLine = "source **Scope:** _scope_ `scope`";
      const formattedTokens = grammar.tokenizeLine(formattedLine, null).tokens;
      for (const [text, scope] of [
        ["Scope:", "markup.bold.markdown"],
        ["_scope_", "markup.italic.markdown"],
        ["`scope`", "markup.inline.raw.string.markdown"],
      ]) {
        const start = formattedLine.indexOf(text);
        const token = formattedTokens.find(
          ({ startIndex, endIndex }) => start >= startIndex && start < endIndex,
        );
        assert.ok(token?.scopes.includes(scope), `${text} should use ${scope}`);
      }
      const source = await readFile(
        path.join(repositoryRoot, "test/fixtures/vscode/input/textmate.spec"),
        "utf8",
      );
      const lines = source.split(/\r?\n/);
      const descriptionLine = lines.findIndex((line) =>
        line.includes("Description code `@spec.StableReferences.R1`"),
      );
      assert.notEqual(
        descriptionLine,
        -1,
        "description prose has an inline-code case",
      );

      let state = null;
      let tokens = [];
      for (let index = 0; index <= descriptionLine; index += 1) {
        const tokenized = grammar.tokenizeLine(lines[index], state);
        state = tokenized.ruleStack;
        if (index === descriptionLine) tokens = tokenized.tokens;
      }

      const line = lines[descriptionLine];
      const reference = "@spec.StableReferences.R1";
      const codeSpan = `\`${reference}\``;
      const codeStart = line.indexOf(codeSpan);
      const codeEnd = codeStart + codeSpan.length;
      const codeTokens = tokens.filter(
        ({ startIndex, endIndex }) =>
          endIndex > codeStart && startIndex < codeEnd,
      );
      assert.ok(codeTokens.length, "the inline-code span is tokenized");
      for (const token of codeTokens) {
        assert.ok(token.scopes.includes("markup.inline.raw.string.markdown"));
        assert.ok(
          !token.scopes.includes("variable.other.reference.workflow"),
          "the reference inside inline code is not reference-colored",
        );
      }
      for (const delimiter of [codeStart, codeEnd - 1]) {
        const token = codeTokens.find(
          ({ startIndex, endIndex }) =>
            startIndex <= delimiter && delimiter < endIndex,
        );
        assert.ok(
          token?.scopes.includes("punctuation.definition.raw.markdown"),
        );
      }

      const liveReferenceStart = line.lastIndexOf(reference);
      const liveReferenceToken = tokens.find(
        ({ startIndex, endIndex }) =>
          startIndex <= liveReferenceStart && liveReferenceStart < endIndex,
      );
      assert.ok(
        liveReferenceToken?.scopes.includes(
          "variable.other.reference.workflow",
        ),
        "the same reference outside inline code keeps its reference scope",
      );
    } finally {
      registry.dispose();
    }
  });

  test("preserves theme colors and syntax scopes across built-in theme rotation", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);

    const workbench = vscode.workspace.getConfiguration("workbench");
    const previousTheme = workbench.get("colorTheme");
    const expectedThemes = [
      { name: "Light+", kind: vscode.ColorThemeKind.Light },
      { name: "Dark+", kind: vscode.ColorThemeKind.Dark },
      {
        name: "Default High Contrast",
        kind: vscode.ColorThemeKind.HighContrast,
      },
      {
        name: "Default High Contrast Light",
        kind: vscode.ColorThemeKind.HighContrastLight,
      },
    ];
    try {
      for (const theme of expectedThemes) {
        await workbench.update(
          "colorTheme",
          theme.name,
          vscode.ConfigurationTarget.Global,
        );
        for (let attempt = 0; attempt < 40; attempt += 1) {
          if (
            vscode.workspace.getConfiguration("workbench").get("colorTheme") ===
              theme.name &&
            vscode.window.activeColorTheme.kind === theme.kind
          ) {
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }

        assert.equal(
          vscode.window.activeColorTheme.kind,
          theme.kind,
          `${theme.name} should be active in the Extension Development Host`,
        );
      }
    } finally {
      await workbench.update(
        "colorTheme",
        previousTheme,
        vscode.ConfigurationTarget.Global,
      );
    }

    const defaults = extension.packageJSON.contributes.configurationDefaults;
    assert.deepEqual(
      defaults["editor.tokenColorCustomizations"],
      {
        textMateRules: [
          {
            scope:
              "entity.name.identifier.workflow, entity.name.section.workflow, entity.name.function.title.workflow",
            settings: { fontStyle: "bold" },
          },
          {
            scope: "variable.other.reference.workflow",
            settings: { fontStyle: "normal" },
          },
        ],
      },
      "the extension owns readable role font styles without taking theme color ownership",
    );
    assert.deepEqual(
      defaults["editor.semanticTokenColorCustomizations"],
      {
        rules: {
          "type.declaration:code-spec": { fontStyle: "bold" },
          "workflowReference.readonly:code-spec": { fontStyle: "normal" },
          "type.declaration:code-plan": { fontStyle: "bold" },
          "workflowReference.readonly:code-plan": { fontStyle: "normal" },
          "type.declaration:code-task": { fontStyle: "bold" },
          "workflowReference.readonly:code-task": { fontStyle: "normal" },
        },
      },
      "semantic declarations and references must keep the same role font styles",
    );
    assert.equal(
      defaults["[code-spec]"]["editor.semanticHighlighting.enabled"],
      true,
    );
    for (const language of ["code-plan", "code-task"]) {
      assert.deepEqual(defaults[`[${language}]`], {
        "editor.semanticHighlighting.enabled": true,
        "editor.defaultFormatter": extension.id,
      });
    }

    const grammar = JSON.parse(
      await readFile(
        grammarPathForScope(extension, "source.workflow-artifact"),
        "utf8",
      ),
    );
    const repository = grammar.repository;
    assert.equal(
      repository.declaration.captures["1"].name,
      "keyword.control.declaration.workflow",
    );
    assert.equal(
      repository.declaration.captures["3"].name,
      "entity.name.identifier.workflow",
    );
    assert.equal(
      repository.field.beginCaptures["2"].name,
      "string.unquoted.attribute.workflow",
    );
    for (const rule of [
      "status-field",
      "priority-field",
      "title-value",
      "multiline-block",
    ]) {
      const capture =
        repository[rule].captures?.["2"] ??
        repository[rule].beginCaptures?.["2"];
      assert.equal(capture.name, "string.unquoted.attribute.workflow");
    }
    assert.equal(
      repository["status-field"].beginCaptures["4"].name,
      "constant.language.status.workflow",
    );
    assert.equal(
      repository["priority-field"].beginCaptures["4"].name,
      "constant.numeric.priority.workflow",
    );
    assert.equal(
      repository["title-value"].beginCaptures["4"].name,
      "entity.name.function.title.workflow",
    );
    assert.equal(
      repository.reference.name,
      "variable.other.reference.workflow",
    );

    const semanticScopes =
      extension.packageJSON.contributes.semanticTokenScopes.find(
        ({ language }) => language === "code-spec",
      )?.scopes;
    assert.deepEqual(semanticScopes["type.declaration"], [
      "entity.name.identifier.workflow",
    ]);
    assert.deepEqual(semanticScopes["workflowReference.readonly"], [
      "variable.other.reference.workflow",
    ]);
    for (const language of ["code-plan", "code-task"]) {
      const scopes = extension.packageJSON.contributes.semanticTokenScopes
        .filter((entry) => entry.language === language)
        .flatMap((entry) => Object.entries(entry.scopes));
      assert.deepEqual(Object.fromEntries(scopes), {
        "type.declaration": ["entity.name.identifier.workflow"],
        "workflowReference.readonly": ["variable.other.reference.workflow"],
      });
    }
    assert.ok(
      extension.packageJSON.contributes.semanticTokenTypes.some(
        ({ id, superType }) =>
          id === "workflowReference" && superType === undefined,
      ),
      "reference tokens must not inherit generic variable theme colors",
    );
  });

  test("eagerly restarts once when an owned child exits after same-PID recovery", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    const testApi = await extension.activate();
    assert.ok(testApi?.enableSpecdLifecycleTraceForTesting);
    const repositoryRoot = path.resolve(extension.extensionPath, "..");
    const scratchRoot = await mkdtemp(
      path.join(repositoryRoot, "test/fixtures/scratch-owned-exit-"),
    );
    const sourcePath = path.join(scratchRoot, "wiki/specs/z/Shared.spec");
    const isAlive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return error?.code === "EPERM";
      }
    };
    const waitForExit = async (pid) => {
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && isAlive(pid))
        await new Promise((resolve) => setTimeout(resolve, 20));
      return !isAlive(pid);
    };
    const childPids = new Set();
    let replacementRetained = false;

    await mkdir(path.dirname(sourcePath), { recursive: true });
    await cp(
      path.join(
        repositoryRoot,
        "test/fixtures/vscode/input/repository/wiki/specs/z/Shared.spec",
      ),
      sourcePath,
    );
    try {
      const source = await vscode.workspace.openTextDocument(
        vscode.Uri.file(sourcePath),
      );
      testApi.enableSpecdLifecycleTraceForTesting();
      const { initialPid, recoveredPid } =
        await testApi.recoverAfterRequestFailureForTesting(source);
      childPids.add(initialPid);
      assert.equal(recoveredPid, initialPid);
      testApi.resetSpecdLifecycleTraceForTesting();

      process.kill(initialPid, "SIGKILL");
      const deadline = Date.now() + 10_000;
      let trace = [];
      let readyEvent;
      while (Date.now() < deadline) {
        trace = testApi.readSpecdLifecycleTraceForTesting();
        readyEvent = trace.find(
          (entry) =>
            entry.type === "owned-child-ready" && entry.pid !== initialPid,
        );
        if (readyEvent) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      assert.ok(
        readyEvent,
        `the adapter eagerly starts a replacement without another provider request; trace: ${JSON.stringify(trace)}`,
      );
      childPids.add(readyEvent.pid);
      transferredRecoveryPidForTeardown = readyEvent.pid;
      await new Promise((resolve) => setTimeout(resolve, 150));
      trace = testApi.readSpecdLifecycleTraceForTesting();
      assert.equal(
        trace.filter(
          (entry) =>
            entry.type === "owned-child-exit" && entry.pid === initialPid,
        ).length,
        1,
      );
      assert.equal(
        trace.filter(
          (entry) =>
            entry.type === "recovery-start" && entry.pid === initialPid,
        ).length,
        1,
      );
      assert.equal(
        trace.filter((entry) => entry.type === "owned-child-spawn").length,
        1,
      );
      assert.equal(
        trace.filter((entry) => entry.type === "owned-child-ready").length,
        1,
      );
      assert.equal(isAlive(readyEvent.pid), true);
      replacementRetained = true;
    } finally {
      if (!replacementRetained) {
        await testApi.stopSpecdForTesting();
        for (const pid of childPids) {
          if (!isAlive(pid)) continue;
          process.kill(pid, "SIGTERM");
          await waitForExit(pid);
        }
        for (const event of testApi.readSpecdLifecycleTraceForTesting()) {
          if (
            event.type !== "owned-child-spawn" ||
            event.pid === undefined ||
            childPids.has(event.pid) ||
            !isAlive(event.pid)
          )
            continue;
          process.kill(event.pid, "SIGTERM");
          await waitForExit(event.pid);
        }
      }
      await rm(scratchRoot, { recursive: true, force: true });
    }
  });
  test("keeps ownership across a request failure and stops that child on deactivation", async () => {
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(extension);
    const testApi = await extension.activate();
    assert.ok(testApi?.recoverAfterRequestFailureForTesting);
    const repositoryRoot = path.resolve(extension.extensionPath, "..");
    const scratchRoot = await mkdtemp(
      path.join(repositoryRoot, "test/fixtures/scratch-owned-recovery-"),
    );
    const sourcePath = path.join(scratchRoot, "wiki/specs/z/Shared.spec");
    let daemonPid;
    let recoveryPromise;
    let stopPromise;
    let releaseRecoveryGap;
    let stopResolved = false;
    const isAlive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return error?.code === "EPERM";
      }
    };
    const waitForExit = async (pid) => {
      const deadline = Date.now() + 3_000;
      while (Date.now() < deadline && isAlive(pid))
        await new Promise((resolve) => setTimeout(resolve, 20));
      return !isAlive(pid);
    };

    await mkdir(path.dirname(sourcePath), { recursive: true });
    await cp(
      path.join(
        repositoryRoot,
        "test/fixtures/vscode/input/repository/wiki/specs/z/Shared.spec",
      ),
      sourcePath,
    );
    try {
      const source = await vscode.workspace.openTextDocument(
        vscode.Uri.file(sourcePath),
      );
      const { initialPid, recoveredPid } =
        await testApi.recoverAfterRequestFailureForTesting(source);
      daemonPid = initialPid;
      assert.equal(
        recoveredPid,
        initialPid,
        "recovery reconnects to the same live owned daemon",
      );
      assert.equal(
        isAlive(initialPid),
        true,
        "the daemon remains alive after recovery",
      );

      daemonPid = initialPid;
      testApi.enableSpecdLifecycleTraceForTesting();
      testApi.resetSpecdLifecycleTraceForTesting();
      let recoveryGapReached;
      const recoveryGap = new Promise((resolve) => {
        recoveryGapReached = resolve;
      });
      const recoveryGapRelease = new Promise((resolve) => {
        releaseRecoveryGap = resolve;
      });
      testApi.pauseAfterRecoveryMapRemovalForTesting(async () => {
        recoveryGapReached();
        await recoveryGapRelease;
      });
      recoveryPromise = testApi
        .recoverAfterRequestFailureForTesting(source)
        .then(
          () => undefined,
          (error) => error,
        );
      await recoveryGap;

      stopPromise = testApi.stopSpecdForTesting().then(() => {
        stopResolved = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(
        stopResolved,
        false,
        "stop waits for recovery paused after the session map entry was removed",
      );
      releaseRecoveryGap();
      const recoveryError = await recoveryPromise;
      assert.ok(recoveryError instanceof Error);
      await stopPromise;
      const trace = testApi.readSpecdLifecycleTraceForTesting();
      assert.equal(
        trace.filter((entry) => entry.type === "connection-start").length,
        0,
        "stop prevents recovery from reconnecting after the gap",
      );
      assert.equal(
        trace.filter((entry) => entry.type === "owned-child-spawn").length,
        0,
        "stop prevents recovery from spawning a child after the gap",
      );
      assert.equal(
        trace.filter(
          (entry) =>
            entry.type === "owned-child-stop" && entry.pid === initialPid,
        ).length,
        1,
        "the original owned child is stopped once",
      );
      await waitForProcessExit(initialPid);
      assert.equal(isAlive(initialPid), false);
      if (transferredRecoveryPidForTeardown !== undefined) {
        await waitForProcessExit(transferredRecoveryPidForTeardown);
        assert.equal(isAlive(transferredRecoveryPidForTeardown), false);
      }
    } finally {
      releaseRecoveryGap?.();
      await recoveryPromise?.catch(() => undefined);
      await stopPromise?.catch(() => undefined);
      await testApi.stopSpecdForTesting();
      const childPids = new Set([
        daemonPid,
        transferredRecoveryPidForTeardown,
        ...testApi
          .readSpecdLifecycleTraceForTesting()
          .filter((entry) => entry.type === "owned-child-spawn")
          .map(({ pid }) => pid),
      ]);
      for (const pid of childPids) {
        if (pid === undefined || !isAlive(pid)) continue;
        process.kill(pid, "SIGTERM");
        await waitForExit(pid);
      }
      await rm(scratchRoot, { recursive: true, force: true });
    }
  });
});
