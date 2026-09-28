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
    readonly semanticTokenTypes?: readonly {
      readonly id: string;
      readonly superType?: string;
    }[];
  };
}

interface TextMateGrammar {
  readonly repository?: Readonly<
    Record<
      string,
      {
        readonly beginCaptures?: Readonly<
          Record<string, { readonly name?: string }>
        >;
        readonly captures?: Readonly<
          Record<string, { readonly name?: string }>
        >;
        readonly contentName?: string;
      }
    >
  >;
}

const manifestPath = new URL("../../vscode/package.json", import.meta.url);
const grammarPath = new URL(
  "../../vscode/syntaxes/workflow.tmLanguage.json",
  import.meta.url,
);

test("workflow roles keep theme colors while enforcing readable font styles", async () => {
  const manifest = JSON.parse(
    await readFile(manifestPath, "utf8"),
  ) as ExtensionManifest;
  const defaults = manifest.contributes.configurationDefaults ?? {};

  assert.deepEqual(
    defaults["editor.tokenColorCustomizations"],
    {
      textMateRules: [
        {
          scope:
            "entity.name.identifier.workflow, entity.name.section.workflow, markup.heading.title.workflow",
          settings: { fontStyle: "bold" },
        },
        {
          scope: "variable.other.reference.workflow",
          settings: { fontStyle: "normal" },
        },
        {
          scope: "comment.other.attribute.workflow",
          settings: { fontStyle: "normal" },
        },
      ],
    },
    "the extension owns role font styles while each theme retains foregrounds",
  );

  assert.deepEqual(defaults["editor.semanticTokenColorCustomizations"], {
    rules: {
      "type.declaration:code-spec": { fontStyle: "bold" },
      "workflowReference.readonly:code-spec": { fontStyle: "normal" },
    },
  });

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
  assert.deepEqual(semanticScopes?.["workflowReference.readonly"], [
    "variable.other.reference.workflow",
  ]);
  assert.equal(
    manifest.contributes.semanticTokenTypes?.find(
      ({ id }) => id === "workflowReference",
    )?.superType,
    undefined,
    "workflow references must not inherit theme styles for generic variables",
  );

  const grammar = JSON.parse(
    await readFile(grammarPath, "utf8"),
  ) as TextMateGrammar;
  assert.equal(
    grammar.repository?.["title-value"]?.captures?.["4"]?.name,
    "markup.heading.title.workflow",
  );
  assert.equal(
    grammar.repository?.declaration?.captures?.["3"]?.name,
    "entity.name.identifier.workflow",
  );
  assert.equal(
    grammar.repository?.["stable-id"]?.captures?.["1"]?.name,
    "entity.name.identifier.workflow",
  );
  assert.equal(
    grammar.repository?.section?.captures?.["2"]?.name,
    "entity.name.section.workflow",
  );
  for (const rule of ["field", "multiline-block", "comment-block"]) {
    assert.equal(
      grammar.repository?.[rule]?.contentName,
      undefined,
      `${rule} prose inherits the editor foreground instead of a string theme color`,
    );
  }
  assert.equal(
    grammar.repository?.field?.beginCaptures?.["2"]?.name,
    "comment.other.attribute.workflow",
  );
});
