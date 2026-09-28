import assert from "node:assert/strict";
import * as vscode from "vscode";

function themeKind(uiTheme) {
  if (uiTheme === "vs") return vscode.ColorThemeKind.Light;
  if (uiTheme === "hc-black") return vscode.ColorThemeKind.HighContrast;
  if (uiTheme === "hc-light") return vscode.ColorThemeKind.HighContrastLight;
  if (uiTheme === "vs-dark") return vscode.ColorThemeKind.Dark;
  return undefined;
}

function contributedThemeCases() {
  return vscode.extensions.all.flatMap((extension) => {
    const themes = extension.packageJSON?.contributes?.themes;
    return Array.isArray(themes)
      ? themes.flatMap((theme) =>
          typeof theme.label === "string"
            ? [
                {
                  extensionId: extension.id,
                  id: theme.id ?? theme.label,
                  name: theme.label,
                  settingName:
                    extension.id === "vscode.theme-defaults"
                      ? theme.id
                      : theme.label,
                  acceptedSettingValues: [theme.id, theme.label].filter(
                    (value) => typeof value === "string",
                  ),
                  kind: themeKind(theme.uiTheme),
                },
              ]
            : [],
        )
      : [];
  });
}

async function activateTheme(themeCase) {
  const settingName = themeCase.settingName ?? themeCase.name;
  const expectedSettings = themeCase.acceptedSettingValues ?? [settingName];
  const isActive = () =>
    expectedSettings.includes(
      vscode.workspace.getConfiguration("workbench").get("colorTheme"),
    ) &&
    (themeCase.kind === undefined ||
      vscode.window.activeColorTheme.kind === themeCase.kind);
  const activationState = (
    activated,
    themeEventObserved,
    activationError = false,
  ) => ({
    activated,
    setting: vscode.workspace.getConfiguration("workbench").get("colorTheme"),
    kind: vscode.window.activeColorTheme.kind,
    themeEventObserved,
    activationError,
  });
  if (isActive()) return activationState(true, false);

  let configurationMatched = false;
  let themeEventObserved = false;
  let configurationListener;
  let themeListener;
  let timeout;
  let activationError;
  const changed = new Promise((resolve) => {
    const check = () => {
      if (configurationMatched && themeEventObserved && isActive()) resolve();
    };
    configurationListener = vscode.workspace.onDidChangeConfiguration(
      (event) => {
        if (event.affectsConfiguration("workbench.colorTheme")) {
          configurationMatched = expectedSettings.includes(
            vscode.workspace.getConfiguration("workbench").get("colorTheme"),
          );
          check();
        }
      },
    );
    themeListener = vscode.window.onDidChangeActiveColorTheme(() => {
      themeEventObserved = true;
      check();
    });
    timeout = setTimeout(resolve, 5000);
  });
  try {
    await vscode.workspace
      .getConfiguration("workbench")
      .update("colorTheme", settingName, vscode.ConfigurationTarget.Global);
    await changed;
  } catch {
    activationError = true;
  } finally {
    configurationListener.dispose();
    themeListener.dispose();
    clearTimeout(timeout);
  }
  return activationState(
    configurationMatched && themeEventObserved && isActive(),
    themeEventObserved,
    activationError,
  );
}

suite("Workflow semantic token theme support", () => {
  test("keeps semantic token scopes available under every installed contributed theme", async function () {
    this.timeout(
      Math.max(30_000, contributedThemeCases().length * 5_000 + 15_000),
    );
    const extension = vscode.extensions.getExtension(
      "workflow-spec.workflow-language-support",
    );
    assert.ok(
      extension,
      "extension is installed in the Extension Development Host",
    );
    await extension.activate();

    const semanticScopes = extension.packageJSON.contributes.semanticTokenScopes
      .filter(({ language }) => language === "code-spec")
      .flatMap(({ scopes }) => Object.entries(scopes));
    const scopeByToken = new Map(semanticScopes);
    assert.deepEqual(scopeByToken.get("type.declaration"), [
      "entity.name.identifier.workflow",
    ]);
    assert.deepEqual(scopeByToken.get("workflowReference.readonly"), [
      "variable.other.reference.workflow",
    ]);

    const workspace = vscode.workspace.workspaceFolders?.[0];
    assert.ok(workspace, "fixture repository is the active workspace");
    const taskUri = vscode.Uri.joinPath(
      workspace.uri,
      "workflow/tasks/RebuildWorkflow/P1.task",
    );
    const document = await vscode.workspace.openTextDocument(taskUri);
    await vscode.window.showTextDocument(document);
    const initialTheme = vscode.workspace
      .getConfiguration("workbench")
      .get("colorTheme");
    const requiredThemeFailures = [];
    const themeActivationFailures = [];
    const allThemeCases = contributedThemeCases().sort(
      (left, right) =>
        left.extensionId.localeCompare(right.extensionId) ||
        left.name.localeCompare(right.name),
    );
    const requiredBuiltInThemes = [
      {
        name: "Light+",
        aliases: ["Light+", "Default Light+"],
      },
      {
        name: "Dark+",
        aliases: ["Dark+", "Default Dark+"],
      },
      {
        name: "Default High Contrast",
        aliases: ["Default High Contrast"],
      },
      {
        name: "Default High Contrast Light",
        aliases: ["Default High Contrast Light", "High Contrast Light"],
      },
    ];
    const requiredBuiltIns = requiredBuiltInThemes.map(({ name, aliases }) => {
      const themeCase = allThemeCases.find(
        ({ extensionId, id, name: label }) =>
          extensionId === "vscode.theme-defaults" &&
          (aliases.includes(id) || aliases.includes(label)),
      );
      assert.ok(
        themeCase,
        `VS Code contributes the required ${name} built-in theme`,
      );
      return {
        ...themeCase,
        name,
        acceptedSettingValues: [
          ...new Set([...themeCase.acceptedSettingValues, ...aliases]),
        ],
      };
    });

    const themeCasesById = new Map(
      requiredBuiltIns.map((themeCase) => [
        themeCase.extensionId + ":" + themeCase.id,
        themeCase,
      ]),
    );
    for (const themeCase of allThemeCases) {
      const key = themeCase.extensionId + ":" + themeCase.id;
      if (!themeCasesById.has(key)) themeCasesById.set(key, themeCase);
    }
    const requiredBuiltInKeys = new Set(
      requiredBuiltIns.map(({ extensionId, id }) => extensionId + ":" + id),
    );

    try {
      console.info(
        "Testing " +
          themeCasesById.size +
          " installed contributed themes in one Extension Development Host.",
      );
      for (const themeCase of themeCasesById.values()) {
        const activation = await activateTheme(themeCase);
        if (!activation.activated) {
          const failure =
            themeCase.extensionId +
            " / " +
            themeCase.name +
            " (setting " +
            String(themeCase.settingName ?? themeCase.name) +
            "; observed setting " +
            String(activation.setting) +
            ", activeColorTheme.kind " +
            String(activation.kind) +
            ", theme event " +
            String(activation.themeEventObserved) +
            (activation.activationError ? ", setting update failed" : "") +
            ")";
          themeActivationFailures.push(failure);
          if (
            requiredBuiltInKeys.has(themeCase.extensionId + ":" + themeCase.id)
          ) {
            requiredThemeFailures.push(failure);
          }
          console.warn("Could not activate contributed theme: " + failure);
          continue;
        }
        assert.ok(
          (themeCase.acceptedSettingValues ?? [themeCase.settingName]).includes(
            vscode.workspace.getConfiguration("workbench").get("colorTheme"),
          ),
          themeCase.name + " remains selected after activation",
        );
        if (themeCase.kind !== undefined) {
          assert.equal(
            vscode.window.activeColorTheme.kind,
            themeCase.kind,
            themeCase.name + " activates the expected theme kind",
          );
        }
        if (themeCase.name === "Light+") {
          console.info(
            "Light+ activation observed workbench.colorTheme=" +
              String(activation.setting) +
              ", activeColorTheme.kind=" +
              String(activation.kind) +
              ", theme event=" +
              String(activation.themeEventObserved),
          );
        }
      }

      if (themeActivationFailures.length) {
        console.warn(
          "Contributed theme activation failures (required built-ins fail the test): " +
            themeActivationFailures.join("; "),
        );
      }
      assert.deepEqual(
        requiredThemeFailures,
        [],
        "Required built-in themes could not be activated:\n" +
          requiredThemeFailures.join("\n"),
      );
    } finally {
      if (typeof initialTheme === "string") {
        await vscode.workspace
          .getConfiguration("workbench")
          .update(
            "colorTheme",
            initialTheme,
            vscode.ConfigurationTarget.Global,
          );
      }
    }
  });
});
