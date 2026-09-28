import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

interface ExtensionManifest {
  readonly contributes: {
    readonly configurationDefaults?: Record<string, unknown>;
    readonly semanticTokenScopes?: readonly {
      readonly language: string;
      readonly scopes: Readonly<Record<string, readonly string[]>>;
    }[];
  };
}

interface TextMateGrammar {
  readonly repository?: Readonly<
    Record<
      string,
      {
        readonly captures?: Readonly<
          Record<string, { readonly name?: string }>
        >;
      }
    >
  >;
}

const manifestPath = new URL("../../vscode/package.json", import.meta.url);
const grammarPath = new URL(
  "../../vscode/syntaxes/workflow.tmLanguage.json",
  import.meta.url,
);

test("workflow styling preserves theme colors and native title scopes", async () => {
  const manifest = JSON.parse(
    await readFile(manifestPath, "utf8"),
  ) as ExtensionManifest;
  const defaults = manifest.contributes.configurationDefaults ?? {};

  assert.deepEqual(
    defaults["editor.tokenColorCustomizations"],
    {
      textMateRules: [
        {
          scope: "markup.heading.title.workflow",
          settings: { fontStyle: "bold" },
        },
        {
          scope: "variable.other.reference.workflow",
          settings: { fontStyle: "bold" },
        },
      ],
    },
    "the extension may add bold styling without taking ownership of token colors",
  );
  assert.equal(
    (defaults["[code-spec]"] as Record<string, unknown> | undefined)?.[
      "editor.semanticHighlighting.enabled"
    ],
    true,
  );

  const semanticScopes = manifest.contributes.semanticTokenScopes?.find(
    ({ language }) => language === "code-spec",
  )?.scopes;
  assert.deepEqual(semanticScopes?.["type.declaration"], [
    "entity.name.identifier.workflow",
  ]);
  assert.deepEqual(semanticScopes?.["variable.readonly"], [
    "variable.other.reference.workflow",
  ]);

  const grammar = JSON.parse(
    await readFile(grammarPath, "utf8"),
  ) as TextMateGrammar;
  assert.equal(
    grammar.repository?.["title-value"]?.captures?.["4"]?.name,
    "markup.heading.title.workflow",
  );
});
