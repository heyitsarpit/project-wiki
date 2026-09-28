import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

interface ThemeStyleFixture {
  readonly theme: string;
  readonly background: string;
  readonly colors: {
    readonly muted: string;
    readonly title: string;
    readonly status: string;
    readonly priority: string;
    readonly reference: string;
  };
}

interface TextMateRule {
  readonly scope: string | readonly string[];
  readonly settings: {
    readonly foreground?: string;
    readonly fontStyle?: string;
  };
}

interface ExtensionManifest {
  readonly contributes: {
    readonly configurationDefaults?: Record<string, unknown>;
    readonly semanticTokenScopes?: readonly {
      readonly language: string;
      readonly scopes: Readonly<Record<string, readonly string[]>>;
    }[];
  };
}

const expectedPath = new URL(
  "../../test/fixtures/vscode/expected/theme-styles.json",
  import.meta.url,
);
const manifestPath = new URL("../../vscode/package.json", import.meta.url);

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

function contrastRatio(foreground: string, background: string): number {
  const light = Math.max(
    relativeLuminance(foreground),
    relativeLuminance(background),
  );
  const dark = Math.min(
    relativeLuminance(foreground),
    relativeLuminance(background),
  );
  return (light + 0.05) / (dark + 0.05);
}

function matchingRule(
  rules: readonly TextMateRule[],
  scope: string,
  theme: string,
): TextMateRule {
  const rule = rules.find(
    (candidate) =>
      candidate.scope === scope ||
      (Array.isArray(candidate.scope) && candidate.scope.includes(scope)),
  );
  assert.ok(rule, `${theme} is missing a TextMate rule for ${scope}`);
  return rule;
}

test("theme palettes style titles and semantic values across built-in themes", async () => {
  const fixtures = JSON.parse(
    await readFile(expectedPath, "utf8"),
  ) as ThemeStyleFixture[];
  const manifest = JSON.parse(
    await readFile(manifestPath, "utf8"),
  ) as ExtensionManifest;
  const defaults = manifest.contributes.configurationDefaults ?? {};
  const tokenCustomizations = defaults[
    "editor.tokenColorCustomizations"
  ] as Record<string, { readonly textMateRules: readonly TextMateRule[] }>;
  const languageDefaults = defaults["[code-spec]"] as
    | Record<string, unknown>
    | undefined;

  for (const fixture of fixtures) {
    const themeRules = tokenCustomizations[`[${fixture.theme}]`]?.textMateRules;
    assert.ok(themeRules, `${fixture.theme} has no workflow palette`);

    const mutedScopes = [
      "keyword.control.declaration.workflow",
      "entity.name.section.workflow",
      "entity.name.field.workflow",
    ];
    for (const scope of mutedScopes) {
      const rule = matchingRule(themeRules, scope, fixture.theme);
      assert.equal(rule.settings.foreground, fixture.colors.muted);
      assert.notEqual(rule.settings.fontStyle, "bold");
    }

    const boldScopes = [
      ["entity.name.identifier.workflow", "title"],
      ["entity.name.title.workflow", "title"],
      ["constant.language.status.workflow", "status"],
      ["constant.numeric.priority.workflow", "priority"],
      ["variable.other.reference.workflow", "reference"],
    ] as const;
    for (const [scope, role] of boldScopes) {
      const rule = matchingRule(themeRules, scope, fixture.theme);
      assert.equal(rule.settings.foreground, fixture.colors[role]);
      assert.equal(rule.settings.fontStyle, "bold");
      assert.ok(
        contrastRatio(rule.settings.foreground, fixture.background) >= 4.5,
        `${fixture.theme} ${role} contrast is below 4.5:1`,
      );
    }

    const semanticValueColors = [
      fixture.colors.status,
      fixture.colors.priority,
      fixture.colors.reference,
    ];
    assert.equal(
      new Set(semanticValueColors).size,
      semanticValueColors.length,
      `${fixture.theme} semantic values need distinct colors`,
    );
    assert.ok(
      contrastRatio(fixture.colors.muted, fixture.background) >= 4.5,
      `${fixture.theme} muted syntax contrast is below 4.5:1`,
    );
  }

  assert.equal(languageDefaults?.["editor.semanticHighlighting.enabled"], true);

  const mappings = manifest.contributes.semanticTokenScopes?.find(
    ({ language }) => language === "code-spec",
  )?.scopes;
  assert.deepEqual(mappings?.["type.declaration"], [
    "entity.name.identifier.workflow",
  ]);
  assert.deepEqual(mappings?.["variable.readonly"], [
    "variable.other.reference.workflow",
  ]);
});
