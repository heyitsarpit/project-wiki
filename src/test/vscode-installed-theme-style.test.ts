import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type {
  IOnigLib,
  IRawTheme,
  ITokenizeLineResult2,
} from "vscode-textmate";

const { parseRawGrammar, Registry } = createRequire(import.meta.url)(
  "vscode-textmate",
) as typeof import("vscode-textmate");
const oniguruma = createRequire(import.meta.url)(
  "vscode-oniguruma",
) as typeof import("vscode-oniguruma");

interface ExtensionManifest {
  readonly name?: string;
  readonly publisher?: string;
  readonly version?: string;
  readonly contributes?: {
    readonly themes?: readonly ThemeContribution[];
    readonly configurationDefaults?: Readonly<Record<string, unknown>>;
  };
}

interface ThemeContribution {
  readonly label: string;
  readonly path: string;
  readonly uiTheme?: string;
}

interface InstalledTheme {
  readonly extensionName: string;
  readonly label: string;
  readonly path: string;
  readonly uiTheme?: string;
}

interface ThemeDocument {
  readonly include?: string | readonly string[];
  readonly tokenColors?: unknown;
  readonly colors?: Readonly<Record<string, string>>;
  readonly semanticTokenColors?: unknown;
}

interface LoadedTheme {
  tokenColors: ThemeRule[];
  colors: Record<string, string>;
  semanticTokenColors: unknown;
}

interface ThemeRule {
  readonly scope?: string | readonly string[];
  readonly settings?: {
    readonly foreground?: string;
    readonly background?: string;
    readonly fontStyle?: string;
  };
}

interface ExtensionStyleRule {
  readonly scope?: string | readonly string[];
  readonly settings?: {
    readonly foreground?: string;
    readonly background?: string;
    readonly fontStyle?: string;
  };
}

interface TokenMetadata {
  readonly foregroundId: number;
  readonly fontStyle: number;
}

interface ThemeFailure {
  readonly theme: string;
  readonly contract: string;
  readonly detail: string;
}

const extensionsDirectory = process.env.WORKFLOW_VSCODE_EXTENSIONS_DIR;
const expectedInstalledThemes = [
  ["Atom One Light", "vs"],
  ["Houston", "vs-dark"],
  ["Mermaid Dark", "vs-dark"],
  ["Mermaid Light", "vs"],
  ["Night Owl (No Italics)", "vs-dark"],
  ["Night Owl", "vs-dark"],
  ["Night Owl Light (No Italics)", "vs"],
  ["Night Owl Light", "vs"],
  ["Nord", "vs-dark"],
  ["One Dark Pro", "vs-dark"],
  ["One Dark Pro Darker", "vs-dark"],
  ["One Dark Pro Flat", "vs-dark"],
  ["One Dark Pro Mix", "vs-dark"],
  ["One Dark Pro Night Flat", "vs-dark"],
  ["slinkwave", "vs-dark"],
  ["Tokyo Night", "vs-dark"],
  ["Tokyo Night Light", "vs"],
  ["Tokyo Night Storm", "vs-dark"],
] as const;
const grammarPath = fileURLToPath(
  new URL("../../vscode/syntaxes/workflow.tmLanguage.json", import.meta.url),
);
const markdownGrammarPath = fileURLToPath(
  new URL(
    "../../test/fixtures/vscode/input/markdown-inline.tmLanguage.json",
    import.meta.url,
  ),
);
const extensionPackagePath = fileURLToPath(
  new URL("../../vscode/package.json", import.meta.url),
);

test(
  "workflow styles preserve legacy title/reference colors and readable prose across all installed themes",
  { skip: extensionsDirectory === undefined },
  async (t) => {
    const root = extensionsDirectory;
    assert.ok(root);
    const themes = await listInstalledThemes(root);
    assert.deepEqual(
      themes.map(({ label, uiTheme }) => [label, uiTheme]),
      expectedInstalledThemes,
      `expected the installed theme set from ${root}`,
    );
    assert.deepEqual(
      themes.reduce(
        (counts, { uiTheme }) => {
          const key = uiTheme ?? "missing";
          counts[key] = (counts[key] ?? 0) + 1;
          return counts;
        },
        {} as Record<string, number>,
      ),
      { vs: 5, "vs-dark": 13 },
      "the installed set contains five light and thirteen dark themes",
    );

    const extensionManifest = parseJsonc<ExtensionManifest>(
      await readFile(extensionPackagePath, "utf8"),
      extensionPackagePath,
    );
    const styleRules = getWorkflowStyleRules(extensionManifest);
    const styleRuleFailures = validateStyleRules(styleRules);

    const installedExtension = await find013Extension(root);
    const oldGrammarPath = join(
      installedExtension,
      "syntaxes",
      "workflow.tmLanguage.json",
    );
    const oldManifestPath = join(installedExtension, "package.json");
    const oldManifest = parseJsonc<ExtensionManifest>(
      await readFile(oldManifestPath, "utf8"),
      oldManifestPath,
    );
    const oldStyleRules = getWorkflowStyleRules(oldManifest);
    const currentGrammarText = await readFile(grammarPath, "utf8");
    const currentGrammar = parseRawGrammar(currentGrammarText, grammarPath);
    const oldGrammar = parseRawGrammar(
      await readFile(oldGrammarPath, "utf8"),
      oldGrammarPath,
    );
    const markdownGrammar = parseRawGrammar(
      await readFile(markdownGrammarPath, "utf8"),
      markdownGrammarPath,
    );
    const onigLib = await createOnigLib();
    const currentRegistry = createGrammarRegistry(
      currentGrammar,
      markdownGrammar,
      onigLib,
    );
    const oldRegistry = createGrammarRegistry(
      oldGrammar,
      markdownGrammar,
      onigLib,
    );
    t.after(() => {
      currentRegistry.dispose();
      oldRegistry.dispose();
    });

    const current = await currentRegistry.loadGrammar(
      "source.workflow-artifact",
    );
    const legacy = await oldRegistry.loadGrammar("source.workflow-artifact");
    assert.ok(current);
    assert.ok(legacy);

    const titleLine = "title Workflow colors";
    const titleValueStart = titleLine.indexOf("Workflow");
    const referenceLine = "@task.RebuildWorkflow.T1A";
    const referenceValueStart = 0;
    assert.ok(
      scopesAt(current, titleLine, titleValueStart).includes(
        "markup.heading.title.workflow",
      ),
      "title value must retain its workflow grammar scope before styling",
    );
    assert.ok(
      scopesAt(current, referenceLine, referenceValueStart).includes(
        "variable.other.reference.workflow",
      ),
      "reference must retain its workflow grammar scope before styling",
    );

    const proseLine = "source A concise workflow value";
    const proseValue = "A concise workflow value";
    const proseValueStart = proseLine.indexOf(proseValue);
    const attributeKeyStart = proseLine.indexOf("source");
    const attributeSamples = [
      "source",
      "must",
      "enforced_by",
      "proven_by",
      "title",
      "status",
      "blocked_by",
      "description",
    ] as const;
    assert.ok(
      !scopesAt(current, proseLine, proseValueStart).some((scope) =>
        scope.startsWith("string"),
      ),
      "unquoted content must inherit the editor foreground instead of string colors",
    );
    assert.ok(
      scopesAt(current, proseLine, attributeKeyStart).includes(
        "comment.other.attribute.workflow",
      ),
      "attribute keys must use the theme's muted comment foreground",
    );
    for (const key of attributeSamples) {
      const line = `${key} A concise workflow value`;
      assert.ok(
        scopesAt(current, line, 0).includes("comment.other.attribute.workflow"),
        `${key} must use the muted attribute-key scope`,
      );
    }

    const boldSamples = [
      ["epic RebuildWorkflow", "RebuildWorkflow"],
      ["        T1A", "T1A"],
      ["        T0", "T0"],
      ["        T1", "T1"],
      ["        O1", "O1"],
      ["        O2", "O2"],
      ["        R1", "R1"],
      ["        R2", "R2"],
      ["tasks", "tasks"],
      ["requirements", "requirements"],
      ["model", "model"],
      ["operations", "operations"],
      ["outcomes", "outcomes"],
      ["decisions", "decisions"],
      [titleLine, "Workflow"],
    ] as const;

    const failures: ThemeFailure[] = styleRuleFailures.map((detail) => ({
      theme: "extension style rules",
      contract: "fontStyle-only role rules",
      detail,
    }));

    for (const theme of themes) {
      const loadedTheme = await loadTheme(theme.path);
      const editorForeground = loadedTheme.colors["editor.foreground"];
      assert.ok(
        editorForeground,
        `${theme.label} must define colors.editor.foreground`,
      );
      const nativeColors = [
        { settings: { foreground: editorForeground } },
        ...loadedTheme.tokenColors,
      ];
      oldRegistry.setTheme({
        settings: [...nativeColors, ...oldStyleRules],
      } as IRawTheme);

      currentRegistry.setTheme({
        settings: [...nativeColors, ...styleRules],
      } as IRawTheme);
      const styledTitle = metadataAt(current, titleLine, titleValueStart);
      const styledReference = metadataAt(
        current,
        referenceLine,
        referenceValueStart,
      );
      const legacyTitle = metadataAt(legacy, titleLine, titleValueStart);
      const legacyReference = metadataAt(
        legacy,
        referenceLine,
        referenceValueStart,
      );
      const styledTitleForeground = foregroundAt(
        currentRegistry,
        styledTitle.foregroundId,
      );
      const styledReferenceForeground = foregroundAt(
        currentRegistry,
        styledReference.foregroundId,
      );
      const legacyTitleForeground = foregroundAt(
        oldRegistry,
        legacyTitle.foregroundId,
      );
      const legacyReferenceForeground = foregroundAt(
        oldRegistry,
        legacyReference.foregroundId,
      );
      if (!sameColor(styledTitleForeground, legacyTitleForeground)) {
        failures.push({
          theme: theme.label,
          contract: "title foreground matches the 0.1.3 resolved foreground",
          detail: `current ${styledTitleForeground}; 0.1.3 ${legacyTitleForeground}`,
        });
      }
      if (!sameColor(styledReferenceForeground, legacyReferenceForeground)) {
        failures.push({
          theme: theme.label,
          contract:
            "reference foreground matches the 0.1.3 resolved foreground",
          detail: `current ${styledReferenceForeground}; 0.1.3 ${legacyReferenceForeground}`,
        });
      }
      if ((styledTitle.fontStyle & 2) === 0) {
        failures.push({
          theme: theme.label,
          contract: "title is bold",
          detail: `effective font-style bits are ${styledTitle.fontStyle}`,
        });
      }
      if ((styledReference.fontStyle & 3) !== 0) {
        failures.push({
          theme: theme.label,
          contract: "reference is regular weight and not italic",
          detail: `effective font-style bits are ${styledReference.fontStyle}`,
        });
      }

      for (const [line, value] of boldSamples) {
        const valueStart = line.indexOf(value);
        const token = metadataAt(current, line, valueStart);
        if ((token.fontStyle & 2) === 0) {
          failures.push({
            theme: theme.label,
            contract: `heading/declaration ${value} is bold`,
            detail: `effective font-style bits are ${token.fontStyle}`,
          });
        }
      }

      const prose = metadataAt(current, proseLine, proseValueStart);
      const proseForeground = foregroundAt(currentRegistry, prose.foregroundId);
      if (!sameColor(proseForeground, editorForeground)) {
        failures.push({
          theme: theme.label,
          contract: "prose uses colors.editor.foreground",
          detail: `resolved ${proseForeground}; editor foreground ${editorForeground}`,
        });
      }
      for (const key of attributeSamples) {
        const line = `${key} A concise workflow value`;
        const attribute = metadataAt(current, line, 0);
        const attributeForeground = foregroundAt(
          currentRegistry,
          attribute.foregroundId,
        );
        if (sameColor(attributeForeground, editorForeground)) {
          failures.push({
            theme: theme.label,
            contract: `${key} attribute key is muted from the editor foreground`,
            detail: `both resolve to ${attributeForeground}`,
          });
        }
        if ((attribute.fontStyle & 1) !== 0) {
          failures.push({
            theme: theme.label,
            contract: `${key} attribute key is not italic`,
            detail: `effective font-style bits are ${attribute.fontStyle}`,
          });
        }
      }

      if (themeHasWorkflowSemanticColor(loadedTheme.semanticTokenColors)) {
        failures.push({
          theme: theme.label,
          contract: "custom reference semantic type has no theme override",
          detail: "theme declares a workflowReference semantic token color",
        });
      }
    }

    assert.deepEqual(
      failures,
      [],
      `Checked ${themes.length} installed themes: ${themes.map(({ label }) => label).join(", ")}\n${failures
        .map(
          ({ theme, contract, detail }) => `- ${theme}: ${contract}: ${detail}`,
        )
        .join("\n")}`,
    );
  },
);

async function listInstalledThemes(root: string): Promise<InstalledTheme[]> {
  const themes: InstalledTheme[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const extensionPath = join(root, entry.name);
    const manifestPath = join(extensionPath, "package.json");
    let manifest: ExtensionManifest;
    try {
      manifest = parseJsonc<ExtensionManifest>(
        await readFile(manifestPath, "utf8"),
        manifestPath,
      );
    } catch (error) {
      if (isMissingFile(error)) continue;
      throw error;
    }
    for (const contribution of manifest.contributes?.themes ?? []) {
      assert.ok(contribution.label, `theme label missing in ${manifestPath}`);
      assert.ok(contribution.path, `theme path missing in ${manifestPath}`);
      themes.push({
        extensionName: entry.name,
        label: contribution.label,
        path: resolve(extensionPath, contribution.path),
        uiTheme: contribution.uiTheme,
      });
    }
  }
  return themes.sort((left, right) =>
    `${left.label} (${left.extensionName})`.localeCompare(
      `${right.label} (${right.extensionName})`,
    ),
  );
}

async function find013Extension(root: string): Promise<string> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const extensionPath = join(root, entry.name);
    const manifestPath = join(extensionPath, "package.json");
    try {
      const manifest = parseJsonc<ExtensionManifest>(
        await readFile(manifestPath, "utf8"),
        manifestPath,
      );
      if (
        manifest.publisher === "workflow-spec" &&
        manifest.name === "workflow-language-support" &&
        manifest.version === "0.1.3"
      ) {
        return extensionPath;
      }
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }
  assert.fail(
    `workflow-spec.workflow-language-support@0.1.3 was not found in ${root}`,
  );
}

async function loadTheme(themePath: string): Promise<LoadedTheme> {
  return loadThemeDocument(themePath, new Set());
}

async function loadThemeDocument(
  themePath: string,
  visited: Set<string>,
): Promise<LoadedTheme> {
  const absolutePath = resolve(themePath);
  assert.ok(
    !visited.has(absolutePath),
    `theme include cycle at ${absolutePath}`,
  );
  visited.add(absolutePath);
  try {
    const parsed = parseJsonc<unknown>(
      await readFile(absolutePath, "utf8"),
      absolutePath,
    );
    if (Array.isArray(parsed)) {
      return {
        tokenColors: parsed as ThemeRule[],
        colors: {},
        semanticTokenColors: undefined,
      };
    }
    const document = parsed as ThemeDocument;
    const included: LoadedTheme = {
      tokenColors: [],
      colors: {},
      semanticTokenColors: undefined,
    };
    const includePaths =
      typeof document.include === "string"
        ? [document.include]
        : (document.include ?? []);
    for (const includePath of includePaths) {
      const includedTheme = await loadThemeDocument(
        resolve(dirname(absolutePath), includePath),
        visited,
      );
      included.tokenColors.push(...includedTheme.tokenColors);
      Object.assign(included.colors, includedTheme.colors);
      if (includedTheme.semanticTokenColors !== undefined) {
        included.semanticTokenColors = {
          ...(included.semanticTokenColors as object | undefined),
          ...(includedTheme.semanticTokenColors as object),
        };
      }
    }

    const tokenColors = document.tokenColors;
    if (tokenColors === undefined) {
      return {
        ...included,
        colors: { ...included.colors, ...document.colors },
        semanticTokenColors:
          document.semanticTokenColors ?? included.semanticTokenColors,
      };
    }
    if (typeof tokenColors === "string") {
      const tokenTheme = await loadThemeDocument(
        resolve(dirname(absolutePath), tokenColors),
        visited,
      );
      return {
        tokenColors: [...included.tokenColors, ...tokenTheme.tokenColors],
        colors: {
          ...included.colors,
          ...tokenTheme.colors,
          ...document.colors,
        },
        semanticTokenColors:
          document.semanticTokenColors ??
          tokenTheme.semanticTokenColors ??
          included.semanticTokenColors,
      };
    }
    assert.ok(
      Array.isArray(tokenColors),
      `invalid tokenColors in ${absolutePath}`,
    );
    return {
      tokenColors: [...included.tokenColors, ...(tokenColors as ThemeRule[])],
      colors: { ...included.colors, ...document.colors },
      semanticTokenColors:
        document.semanticTokenColors ?? included.semanticTokenColors,
    };
  } finally {
    visited.delete(absolutePath);
  }
}

function createGrammarRegistry(
  grammar: ReturnType<typeof parseRawGrammar>,
  markdownGrammar: ReturnType<typeof parseRawGrammar>,
  onigLib: IOnigLib,
): InstanceType<typeof Registry> {
  return new Registry({
    onigLib: Promise.resolve(onigLib),
    theme: { settings: [] },
    loadGrammar: async (scopeName) => {
      if (scopeName === "source.workflow-artifact") return grammar;
      if (scopeName === "text.html.markdown") return markdownGrammar;
      return null;
    },
  });
}

function getWorkflowStyleRules(
  manifest: ExtensionManifest,
): ExtensionStyleRule[] {
  const defaults = manifest.contributes?.configurationDefaults;
  const tokenCustomizations = defaults?.["editor.tokenColorCustomizations"] as
    | { readonly textMateRules?: readonly ExtensionStyleRule[] }
    | undefined;
  return [...(tokenCustomizations?.textMateRules ?? [])];
}

function validateStyleRules(rules: readonly ExtensionStyleRule[]): string[] {
  const failures: string[] = [];
  for (const rule of rules) {
    if (rule.settings?.foreground !== undefined) {
      failures.push(
        `rule ${String(rule.scope)} sets foreground ${rule.settings.foreground}`,
      );
    }
    if (rule.settings?.background !== undefined) {
      failures.push(
        `rule ${String(rule.scope)} sets background ${rule.settings.background}`,
      );
    }
  }
  for (const [scope, fontStyle] of [
    ["entity.name.identifier.workflow", "bold"],
    ["entity.name.section.workflow", "bold"],
    ["markup.heading.title.workflow", "bold"],
    ["variable.other.reference.workflow", "normal"],
    ["comment.other.attribute.workflow", "normal"],
  ] as const) {
    const matchingRule = rules.find((rule) =>
      scopeSelectors(rule).includes(scope),
    );
    if (!matchingRule) {
      failures.push(`missing style rule for ${scope}`);
      continue;
    }
    if (matchingRule.settings?.fontStyle !== fontStyle) {
      failures.push(
        `rule for ${scope} must set fontStyle to ${fontStyle}, got ${String(matchingRule.settings?.fontStyle)}`,
      );
    }
    if (matchingRule.settings?.foreground !== undefined) {
      failures.push(`rule for ${scope} must omit foreground`);
    }
    if (matchingRule.settings?.background !== undefined) {
      failures.push(`rule for ${scope} must omit background`);
    }
  }
  return failures;
}

function foregroundAt(
  registry: InstanceType<typeof Registry>,
  foregroundId: number,
): string {
  const foreground = registry.getColorMap()[foregroundId];
  assert.ok(foreground, `no TextMate color for foreground id ${foregroundId}`);
  return foreground;
}

function sameColor(left: string, right: string): boolean {
  const normalize = (color: string) => {
    const lower = color.toLowerCase();
    return lower.length === 7 ? `${lower}ff` : lower;
  };
  return normalize(left) === normalize(right);
}

function themeHasWorkflowSemanticColor(semanticTokenColors: unknown): boolean {
  if (typeof semanticTokenColors !== "object" || semanticTokenColors === null) {
    return false;
  }
  return Object.keys(semanticTokenColors).some((token) =>
    token.toLowerCase().startsWith("workflowreference"),
  );
}

function scopeSelectors(rule: ExtensionStyleRule): string[] {
  const scopeList =
    typeof rule.scope === "string" ? [rule.scope] : (rule.scope ?? []);
  return scopeList.flatMap((scope) =>
    scope.split(",").map((part) => part.trim()),
  );
}

function scopesAt(
  grammar: ReturnType<typeof Registry.prototype.loadGrammar> extends Promise<
    infer T
  >
    ? NonNullable<T>
    : never,
  line: string,
  character: number,
): string[] {
  const tokens = grammar.tokenizeLine(line, null).tokens;
  const token = tokens.find(
    ({ startIndex, endIndex }) =>
      startIndex <= character && character < endIndex,
  );
  assert.ok(token, `no TextMate token covers index ${character} in ${line}`);
  return token.scopes;
}

function metadataAt(
  grammar: ReturnType<typeof Registry.prototype.loadGrammar> extends Promise<
    infer T
  >
    ? NonNullable<T>
    : never,
  line: string,
  character: number,
): TokenMetadata {
  const result = grammar.tokenizeLine2(line, null);
  const token = tokenMetadataAt(result, line.length, character);
  return {
    foregroundId: (token >>> 15) & 0x1ff,
    fontStyle: (token >>> 11) & 0xf,
  };
}

function tokenMetadataAt(
  result: ITokenizeLineResult2,
  lineLength: number,
  character: number,
): number {
  const { tokens } = result;
  for (let index = 0; index < tokens.length; index += 2) {
    const start = tokens[index];
    const end = tokens[index + 2] ?? lineLength;
    const metadata = tokens[index + 1];
    if (
      start !== undefined &&
      metadata !== undefined &&
      start <= character &&
      character < end
    ) {
      return metadata;
    }
  }
  assert.fail(`no TextMate metadata covers index ${character}`);
}

async function createOnigLib(): Promise<IOnigLib> {
  const wasmPath = fileURLToPath(
    new URL(
      "../../node_modules/vscode-oniguruma/release/onig.wasm",
      import.meta.url,
    ),
  );
  const wasm = await readFile(wasmPath);
  const wasmBytes = wasm.buffer.slice(
    wasm.byteOffset,
    wasm.byteOffset + wasm.byteLength,
  ) as ArrayBuffer;
  await oniguruma.loadWASM(wasmBytes);
  return {
    createOnigScanner: oniguruma.createOnigScanner,
    createOnigString: oniguruma.createOnigString,
  };
}

function parseJsonc<T>(source: string, sourcePath: string): T {
  const withoutComments = removeJsonComments(source, sourcePath);
  const withoutTrailingCommas = removeTrailingCommas(withoutComments);
  try {
    return JSON.parse(withoutTrailingCommas) as T;
  } catch (error) {
    throw new Error(`could not parse JSONC theme file ${sourcePath}`, {
      cause: error,
    });
  }
}

function removeJsonComments(source: string, sourcePath: string): string {
  let output = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (inString) {
      output += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      output += character;
      continue;
    }
    if (character === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      output += "\n";
      continue;
    }
    if (character === "/" && next === "*") {
      index += 2;
      let closed = false;
      while (index < source.length) {
        if (source[index] === "*" && source[index + 1] === "/") {
          index += 1;
          closed = true;
          break;
        }
        if (source[index] === "\n") output += "\n";
        index += 1;
      }
      assert.ok(closed, `unterminated JSONC comment in ${sourcePath}`);
      continue;
    }
    output += character;
  }
  return output;
}

function removeTrailingCommas(source: string): string {
  let output = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (inString) {
      output += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      output += character;
      continue;
    }
    if (character === ",") {
      let lookahead = index + 1;
      while (/\s/.test(source[lookahead] ?? "")) lookahead += 1;
      if (source[lookahead] === "}" || source[lookahead] === "]") continue;
    }
    output += character;
  }
  return output;
}

function isMissingFile(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}
