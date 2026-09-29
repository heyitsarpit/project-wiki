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
        readonly patterns?: readonly { readonly include?: string }[];
        readonly while?: string;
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
            "entity.name.identifier.workflow, entity.name.section.workflow, entity.name.function.title.workflow, markup.bold.markdown",
          settings: { fontStyle: "bold" },
        },
        {
          scope: "markup.italic.markdown",
          settings: { fontStyle: "italic" },
        },
        {
          scope: "variable.other.reference.workflow",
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
      "type.declaration:code-plan": { fontStyle: "bold" },
      "workflowReference.readonly:code-plan": { fontStyle: "normal" },
      "type.declaration:code-task": { fontStyle: "bold" },
      "workflowReference.readonly:code-task": { fontStyle: "normal" },
    },
  });

  assert.equal(
    (defaults["[code-spec]"] as Record<string, unknown> | undefined)?.[
      "editor.semanticHighlighting.enabled"
    ],
    true,
  );
  for (const language of ["code-plan", "code-task"]) {
    assert.deepEqual(defaults[`[${language}]`], {
      "editor.semanticHighlighting.enabled": true,
      "editor.defaultFormatter": "workflow-spec.workflow-language-support",
    });
  }

  const semanticScopes = manifest.contributes.semanticTokenScopes?.find(
    ({ language }) => language === "code-spec",
  )?.scopes;
  assert.deepEqual(semanticScopes?.["type.declaration"], [
    "entity.name.identifier.workflow",
  ]);
  assert.deepEqual(semanticScopes?.["workflowReference.readonly"], [
    "variable.other.reference.workflow",
  ]);
  for (const language of ["code-plan", "code-task"]) {
    const scopes = manifest.contributes.semanticTokenScopes
      ?.filter((entry) => entry.language === language)
      .flatMap((entry) => Object.entries(entry.scopes));
    assert.deepEqual(Object.fromEntries(scopes ?? []), {
      "type.declaration": ["entity.name.identifier.workflow"],
      "workflowReference.readonly": ["variable.other.reference.workflow"],
      "string.documentation": ["markup.inline.raw.string.markdown"],
    });
  }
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
    grammar.repository?.["title-value"]?.beginCaptures?.["4"]?.name,
    "entity.name.function.title.workflow",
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
  for (const rule of [
    "status-field",
    "priority-field",
    "title-value",
    "field",
    "multiline-block",
  ]) {
    const keyScope: string | undefined =
      grammar.repository?.[rule]?.captures?.["2"]?.name ??
      grammar.repository?.[rule]?.beginCaptures?.["2"]?.name;
    assert.equal(
      keyScope,
      "string.unquoted.attribute.workflow",
      `${rule} keys use the theme's default string foreground`,
    );
  }
  for (const rule of [
    "status-field",
    "priority-field",
    "field",
    "multiline-block",
    "comment-block",
  ]) {
    assert.equal(
      grammar.repository?.[rule]?.contentName,
      undefined,
      `${rule} values inherit the editor foreground instead of a string theme color`,
    );
    assert.equal(
      typeof grammar.repository?.[rule]?.while,
      "string",
      `${rule} keeps aligned continuation lines in the field scope`,
    );
  }
  assert.deepEqual(
    grammar.repository?.["inline-prose"]?.patterns?.map(
      ({ include }) => include,
    ),
    [
      "text.html.markdown#escape",
      "text.html.markdown#raw",
      "text.html.markdown#bold",
      "text.html.markdown#italic",
      "#reference",
    ],
    "workflow prose preserves Markdown bold, italic, and code scopes",
  );
});
