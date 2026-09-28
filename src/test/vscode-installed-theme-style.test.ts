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
}

interface InstalledTheme {
  readonly extensionName: string;
  readonly label: string;
  readonly path: string;
}

interface ThemeDocument {
  readonly include?: string | readonly string[];
  readonly tokenColors?: unknown;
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
  "workflow styles preserve native colors and bold titles/references in every installed theme",
  { skip: extensionsDirectory === undefined },
  async (t) => {
    const root = extensionsDirectory;
    assert.ok(root);
    const themes = await listInstalledThemes(root);
    assert.ok(themes.length > 0, `no contributed themes found in ${root}`);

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

    const fieldNames = [
      "labels",
      "blocked-by",
      "blocked_by",
      "defer-until",
      "defer_until",
      "deleted-at",
      "deleted_at",
      "deletion-reason",
      "deletion_reason",
      "cleanup-when-unreferenced",
      "cleanup_when_unreferenced",
      "derived",
      "derived_from",
      "enforced-by",
      "enforced_by",
      "found-in",
      "found_in",
      "open-by",
      "open_by",
      "proven-by",
      "proven_by",
      "realized-by",
      "realized_by",
      "work-type",
      "work_type",
    ];
    const unscopedFieldNames = fieldNames.filter((fieldName) => {
      const fieldLine = `${fieldName} A concise workflow value`;
      const valueStart = fieldLine.indexOf("A concise workflow value");
      return !scopesAt(current, fieldLine, valueStart).includes(
        "string.unquoted.attribute.workflow",
      );
    });
    assert.deepEqual(
      unscopedFieldNames,
      [],
      "legacy and current field spellings must keep the native field-value scope",
    );

    const legacyFieldLine = "labels A concise workflow value";
    const fieldValue = "A concise workflow value";
    const legacyValueStart = legacyFieldLine.indexOf(fieldValue);
    const legacyFieldScopes = scopesAt(
      legacy,
      legacyFieldLine,
      legacyValueStart,
    );
    assert.ok(
      legacyFieldScopes.includes("string.unquoted.attribute.workflow"),
      `0.1.3 field value must include its native scope: ${legacyFieldScopes.join(" ")}`,
    );

    const failures: ThemeFailure[] = styleRuleFailures.map((detail) => ({
      theme: "extension style rules",
      contract: "fontStyle-only title/reference rules",
      detail,
    }));

    for (const theme of themes) {
      const nativeColors = await loadThemeTokenColors(theme.path);
      const nativeTheme = { settings: nativeColors } as IRawTheme;
      currentRegistry.setTheme(nativeTheme);
      oldRegistry.setTheme({
        settings: [...nativeColors, ...oldStyleRules],
      } as IRawTheme);

      const legacyField = metadataAt(legacy, legacyFieldLine, legacyValueStart);
      const currentField = metadataAt(
        current,
        legacyFieldLine,
        legacyValueStart,
      );
      if (currentField.foregroundId !== legacyField.foregroundId) {
        failures.push({
          theme: theme.label,
          contract: "field value keeps its 0.1.3 theme color",
          detail: `current foreground id ${currentField.foregroundId}; 0.1.3 foreground id ${legacyField.foregroundId}`,
        });
      }

      const baseTitle = metadataAt(current, titleLine, titleValueStart);
      const baseReference = metadataAt(
        current,
        referenceLine,
        referenceValueStart,
      );

      currentRegistry.setTheme({
        settings: [...nativeColors, ...styleRules],
      } as IRawTheme);
      const styledTitle = metadataAt(current, titleLine, titleValueStart);
      const styledReference = metadataAt(
        current,
        referenceLine,
        referenceValueStart,
      );

      if ((styledTitle.fontStyle & 2) === 0) {
        failures.push({
          theme: theme.label,
          contract: "title is bold",
          detail: `effective font-style bits are ${styledTitle.fontStyle}`,
        });
      }
      if ((styledReference.fontStyle & 2) === 0) {
        failures.push({
          theme: theme.label,
          contract: "reference is bold",
          detail: `effective font-style bits are ${styledReference.fontStyle}`,
        });
      }
      if (styledTitle.foregroundId !== baseTitle.foregroundId) {
        failures.push({
          theme: theme.label,
          contract: "title foreground remains theme-owned",
          detail: `native foreground id ${baseTitle.foregroundId}; styled foreground id ${styledTitle.foregroundId}`,
        });
      }
      if (styledReference.foregroundId !== baseReference.foregroundId) {
        failures.push({
          theme: theme.label,
          contract: "reference foreground remains theme-owned",
          detail: `native foreground id ${baseReference.foregroundId}; styled foreground id ${styledReference.foregroundId}`,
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

async function loadThemeTokenColors(themePath: string): Promise<ThemeRule[]> {
  return loadThemeDocument(themePath, new Set());
}

async function loadThemeDocument(
  themePath: string,
  visited: Set<string>,
): Promise<ThemeRule[]> {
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
    if (Array.isArray(parsed)) return parsed as ThemeRule[];
    const document = parsed as ThemeDocument;
    const included: ThemeRule[] = [];
    const includePaths =
      typeof document.include === "string"
        ? [document.include]
        : (document.include ?? []);
    for (const includePath of includePaths) {
      included.push(
        ...(await loadThemeDocument(
          resolve(dirname(absolutePath), includePath),
          visited,
        )),
      );
    }

    const tokenColors = document.tokenColors;
    if (tokenColors === undefined) return included;
    if (typeof tokenColors === "string") {
      return [
        ...included,
        ...(await loadThemeDocument(
          resolve(dirname(absolutePath), tokenColors),
          visited,
        )),
      ];
    }
    assert.ok(
      Array.isArray(tokenColors),
      `invalid tokenColors in ${absolutePath}`,
    );
    return [...included, ...(tokenColors as ThemeRule[])];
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
  for (const scope of [
    "markup.heading.title.workflow",
    "variable.other.reference.workflow",
  ]) {
    const matchingRule = rules.find((rule) =>
      scopeSelectors(rule).includes(scope),
    );
    if (!matchingRule) {
      failures.push(`missing style rule for ${scope}`);
      continue;
    }
    if (matchingRule.settings?.fontStyle !== "bold") {
      failures.push(
        `rule for ${scope} must set fontStyle to bold, got ${String(matchingRule.settings?.fontStyle)}`,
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
