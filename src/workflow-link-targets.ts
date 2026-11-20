import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

import { Result, Schema } from "effect";

import type {
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "./repository-discovery.js";
import type { WorkflowLink } from "./workflow-links.js";
import { headingSlug } from "./markdown-scan.js";
import { RECORDS_DIR } from "./records-dir.js";

export { headingSlug };

/** The repository-relative path of the workflow project config. */
export const workflowConfigPath = (): string => `${RECORDS_DIR}/config.json`;

/**
 * The workflow project config, `RECORDS_DIR/config.json`.
 *
 * Details: `skills` is the ordered array of skill-library roots, each relative
 * to the repository root or absolute, such as `.agents/skills` or a suite
 * checkout. `skill:NAME` resolves to the first `<root>/NAME/SKILL.md` that
 * exists. A root that is not a directory is a `WORKFLOW_CONFIG` diagnostic.
 *
 * `kinds` declares the Markdown document kinds, each with an optional `status` list; a kind with no
 * list is a living document. It replaces the default kinds. `areas` lists the commit areas. A kind
 * named like a built-in record is a `WORKFLOW_CONFIG` diagnostic.
 */
export const WorkflowProjectConfigSchema = Schema.Struct({
  skills: Schema.optionalKey(Schema.Array(Schema.String)),
  kinds: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        status: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    ),
  ),
  areas: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type WorkflowProjectConfig = typeof WorkflowProjectConfigSchema.Type;

/** One installed skill, found through the configured roots. */
export interface InstalledSkill {
  readonly name: string;
  readonly path: string;
  readonly headings: ReadonlySet<string>;
  readonly applies: readonly { readonly name: string; readonly line: number }[];
}

/** Code and skill links resolved against the filesystem, with their diagnostics. */
export interface LinkTargetResolution {
  readonly diagnostics: readonly RepositoryDiagnostic[];
  readonly skills: ReadonlyMap<string, InstalledSkill>;
  readonly appliesLinks: readonly WorkflowLink[];
  readonly dangling: readonly WorkflowLink[];
}

/** Names a document kind may not take: they are records with their own files. */
export const builtinRecordKinds: ReadonlySet<string> = new Set([
  "plan",
  "epic",
  "phase",
  "task",
  "spec",
  "log",
]);

const decodeConfig = Schema.decodeUnknownResult(WorkflowProjectConfigSchema);

const skillNamePattern = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Memo of the reads and git answers that link checks make, owned by one long-lived workspace.
 *
 * Files are keyed by stat signature and read again whenever it moves, so a cached text is never stale
 * for a file that exists. Git answers are kept only when positive: a commit that exists is not removed
 * by an edit, while a missing one can appear, so a negative answer is always asked again.
 */
export interface LinkTargetCache {
  /**
   * The observation epoch. A file read is trusted within the epoch that stat'ed it: the owner starts
   * a new epoch whenever it observes the disk, so reads between two observations cost no stat.
   */
  epoch: number;
  readonly files: Map<
    string,
    {
      readonly signature: string | undefined;
      readonly text: string | undefined;
      readonly epoch: number;
    }
  >;
  /** Parsed headings and metadata of each skill file, reused while its text is unchanged. */
  readonly skillParses: Map<
    string,
    {
      readonly text: string;
      readonly headings: ReadonlySet<string>;
      readonly applies: InstalledSkill["applies"];
    }
  >;
  readonly configs: Map<
    string,
    {
      readonly signature: string;
      readonly result: {
        readonly config: WorkflowProjectConfig;
        readonly diagnostics: readonly RepositoryDiagnostic[];
      };
    }
  >;
  readonly gitAnswers: Set<string>;
}

/**
 * Record that the owner just observed `path` with `signature` in the current epoch. A cached read whose
 * signature still matches is then trusted for this epoch without a second stat.
 */
export function noteObservedSignature(
  cache: LinkTargetCache,
  path: string,
  signature: string | undefined,
): void {
  const hit = cache.files.get(path);
  if (
    hit !== undefined &&
    hit.signature === signature &&
    hit.epoch !== cache.epoch
  )
    cache.files.set(path, { ...hit, epoch: cache.epoch });
}

export function createLinkTargetCache(): LinkTargetCache {
  return {
    epoch: 0,
    files: new Map(),
    skillParses: new Map(),
    configs: new Map(),
    gitAnswers: new Set(),
  };
}

/** Stat signature of a regular file; undefined when it is missing or not a file. */
async function fileSignature(path: string): Promise<string | undefined> {
  try {
    const details = await stat(path);
    return details.isFile()
      ? `${details.size}:${details.mtimeMs}:${details.ino}`
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A file's text, read again only when its signature moved within an epoch; undefined when it is not a
 * file. Within one epoch the first observation stands, so repeated checks cost no stat.
 */
async function fileText(
  path: string,
  cache: LinkTargetCache | undefined,
): Promise<string | undefined> {
  if (cache === undefined)
    return (await isFile(path)) ? readFile(path, "utf8") : undefined;
  const hit = cache.files.get(path);
  if (hit?.epoch === cache.epoch) return hit.text;
  // The signature is taken before the read: a write racing the read leaves a stale signature, so
  // the next epoch reads again instead of trusting the new text under the old signature.
  const signature = await fileSignature(path);
  if (signature === undefined) {
    cache.files.set(path, { signature, text: undefined, epoch: cache.epoch });
    return undefined;
  }
  if (hit?.signature === signature) {
    cache.files.set(path, { signature, text: hit.text, epoch: cache.epoch });
    return hit.text;
  }
  const text = await readFile(path, "utf8");
  cache.files.set(path, { signature, text, epoch: cache.epoch });
  return text;
}

/** Read and decode `RECORDS_DIR/config.json`; a missing file is an empty config. */
export async function readWorkflowProjectConfig(
  root: string,
  cache?: LinkTargetCache,
): Promise<{
  readonly config: WorkflowProjectConfig;
  readonly diagnostics: readonly RepositoryDiagnostic[];
}> {
  const path = join(root, workflowConfigPath());
  const signature = cache ? await fileSignature(path) : undefined;
  const hit = signature === undefined ? undefined : cache?.configs.get(path);
  if (hit && hit.signature === signature) return hit.result;
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return { config: {}, diagnostics: [] };
    return invalid(
      `${RECORDS_DIR}/config.json cannot be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const result = parseWorkflowProjectConfig(text);
  if (cache && signature !== undefined)
    cache.configs.set(path, { signature, result });
  return result;
}

function invalid(message: string): {
  readonly config: WorkflowProjectConfig;
  readonly diagnostics: readonly RepositoryDiagnostic[];
} {
  return {
    config: {},
    diagnostics: [
      {
        filePath: workflowConfigPath(),
        line: 1,
        code: "WORKFLOW_CONFIG",
        message,
      },
    ],
  };
}

function parseWorkflowProjectConfig(text: string): {
  readonly config: WorkflowProjectConfig;
  readonly diagnostics: readonly RepositoryDiagnostic[];
} {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return invalid(
      `${RECORDS_DIR}/config.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const decoded = decodeConfig(value);
  const kinds = (value as { kinds?: unknown } | null)?.kinds;
  if (!Result.isSuccess(decoded) || Array.isArray(kinds))
    return invalid(
      `${RECORDS_DIR}/config.json must look like {"skills": ["<skill library root>"], "kinds": {"<kind>": {"status": ["<value>"]}}, "areas": ["<area>"]}.`,
    );
  const reserved = Object.keys(decoded.success.kinds ?? {}).find((kind) =>
    builtinRecordKinds.has(kind),
  );
  return reserved === undefined
    ? { config: decoded.success, diagnostics: [] }
    : invalid(
        `${RECORDS_DIR}/config.json: kind "${reserved}" is a built-in record and cannot be a document kind.`,
      );
}

function frontmatterApplies(
  text: string,
): { readonly name: string; readonly line: number }[] {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return [];
  const end = lines.findIndex(
    (line, index) => index > 0 && line.trim() === "---",
  );
  const applies: { name: string; line: number }[] = [];
  for (let index = 1; index < end; index += 1) {
    const field = /^\s+applies:\s*(.*)$/.exec(lines[index]!);
    if (!field) continue;
    const inline = /^\[(.*)\]$/.exec(field[1]!.trim());
    if (inline) {
      for (const name of inline[1]!.split(","))
        if (name.trim()) applies.push({ name: name.trim(), line: index + 1 });
      continue;
    }
    for (let item = index + 1; item < end; item += 1) {
      const entry = /^\s+-\s+(\S+)\s*$/.exec(lines[item]!);
      if (!entry) break;
      applies.push({ name: entry[1]!, line: item + 1 });
    }
  }
  return applies;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** A skill's headings and metadata, parsed again only when its text changed. */
function parsedSkill(
  path: string,
  text: string,
  cache: LinkTargetCache | undefined,
): {
  readonly headings: ReadonlySet<string>;
  readonly applies: InstalledSkill["applies"];
} {
  const hit = cache?.skillParses.get(path);
  if (hit !== undefined && hit.text === text) return hit;
  const parsed = {
    text,
    headings: new Set(
      [...text.matchAll(/^#+\s+(.+)$/gm)].map((match) =>
        headingSlug(match[1]!.trim()),
      ),
    ),
    applies: frontmatterApplies(text),
  };
  cache?.skillParses.set(path, parsed);
  return parsed;
}

async function installedSkills(
  root: string,
  roots: readonly string[],
  names: ReadonlySet<string>,
  cache: LinkTargetCache | undefined,
): Promise<Map<string, InstalledSkill>> {
  const skills = new Map<string, InstalledSkill>();
  const pending = [...names];
  const seen = new Set(pending);
  while (pending.length) {
    const name = pending.pop()!;
    for (const skillsRoot of roots) {
      const path = join(resolve(root, skillsRoot), name, "SKILL.md");
      const text = await fileText(path, cache);
      if (text === undefined) continue;
      const parsed = parsedSkill(path, text, cache);
      const applies = parsed.applies;
      skills.set(name, {
        name,
        path,
        headings: parsed.headings,
        applies,
      });
      for (const { name: applied } of applies)
        if (skillNamePattern.test(applied) && !seen.has(applied)) {
          seen.add(applied);
          pending.push(applied);
        }
      break;
    }
  }
  return skills;
}

function displayPath(root: string, path: string): string {
  const inside = relative(root, path);
  return inside && !inside.startsWith("..") && !isAbsolute(inside)
    ? inside.split(sep).join("/")
    : path;
}

/**
 * Resolve `code:` and `skill:` links against the filesystem.
 *
 * When to use: at the repository edge of `wk check`, `wk refs`
 * and `wk status`; record links are resolved purely elsewhere.
 *
 * Details: `code:PATH?` marks a file not yet written: the path must stay inside
 * the repository, and the file need not exist. `code:PATH` must name a file inside the repository and
 * `code:PATH#TEXT` must also contain TEXT. `skill:NAME` resolves through the
 * config's ordered `skills` array, the first root that has `NAME/SKILL.md`
 * winning, and `skill:NAME#slug` must match a heading slug of that skill. The
 * `metadata.applies` list of every skill reached is a list of links too
 * (`via: "metadata.applies"`), so a deleted skill shows up as dangling.
 */
export async function resolveLinkTargets(
  root: string,
  links: readonly WorkflowLink[],
  config: WorkflowProjectConfig,
  cache?: LinkTargetCache,
): Promise<LinkTargetResolution> {
  const repository = resolve(root);
  const diagnostics: RepositoryDiagnostic[] = [];
  const dangling: WorkflowLink[] = [];
  const fail = (link: WorkflowLink, code: string, message: string) => {
    dangling.push(link);
    diagnostics.push({
      filePath: link.filePath,
      line: link.line,
      code,
      message,
    });
  };
  const readTexts = new Map<string, Promise<string | undefined>>();
  const readCode = (path: string) => {
    if (!readTexts.has(path)) readTexts.set(path, fileText(path, cache));
    return readTexts.get(path)!;
  };
  for (const link of links.filter(({ kind }) => kind === "code")) {
    const match = /^code:([^#:?]+)(\?)?(?::(\d+))?(?:#(.+))?$/.exec(
      link.target,
    )!;
    const planned = match[2] !== undefined;
    const lineNumber = match[3] === undefined ? undefined : Number(match[3]);
    const needle = match[4];
    const path = resolve(repository, match[1]!);
    const inside = relative(repository, path);
    if (!inside || inside.startsWith("..") || isAbsolute(match[1]!)) {
      fail(
        link,
        "UNRESOLVED_CODE_LINK",
        `Code link ${link.target} is outside the repository.`,
      );
      continue;
    }
    const text = await readCode(path);
    if (planned) continue;
    if (text === undefined)
      fail(
        link,
        "UNRESOLVED_CODE_LINK",
        `Code link ${link.target}: no file ${match[1]}.`,
      );
    else if (
      lineNumber !== undefined &&
      (lineNumber < 1 ||
        lineNumber > text.replace(/\n$/, "").split("\n").length)
    )
      fail(
        link,
        "UNRESOLVED_CODE_LINK",
        `Code link ${link.target}: ${match[1]} has ${text.replace(/\n$/, "").split("\n").length} lines, not line ${lineNumber}.`,
      );
    else if (needle !== undefined && !text.includes(needle))
      fail(
        link,
        "UNRESOLVED_CODE_LINK",
        `Code link ${link.target}: ${match[1]} does not contain "${needle}".`,
      );
  }

  const roots = config.skills ?? [];
  for (const skillsRoot of roots)
    if (!(await isDirectory(resolve(repository, skillsRoot))))
      diagnostics.push({
        filePath: workflowConfigPath(),
        line: 1,
        code: "WORKFLOW_CONFIG",
        message: `Skills root ${skillsRoot} is not a directory.`,
      });
  const skillLinks = links.filter(({ kind }) => kind === "skill");
  const names = new Set(
    skillLinks.map(({ target }) => /^skill:([^#]+)/.exec(target)![1]!),
  );
  const skills = await installedSkills(repository, roots, names, cache);
  const appliesLinks: WorkflowLink[] = [...skills.values()].flatMap((skill) =>
    skill.applies.map(({ name, line }) => ({
      filePath: displayPath(repository, skill.path),
      line,
      target: `skill:${name}`,
      written: name,
      via: "metadata.applies",
      kind: "skill" as const,
    })),
  );
  for (const link of [...skillLinks, ...appliesLinks]) {
    const match = /^skill:([^#]+)(?:#(.+))?$/.exec(link.target)!;
    const skill = skills.get(match[1]!);
    if (!skill)
      fail(
        link,
        "UNRESOLVED_SKILL_LINK",
        roots.length
          ? `Skill link ${link.target}: no skill ${match[1]} under ${roots.join(", ")}.`
          : `Skill link ${link.target}: no skills are configured in ${workflowConfigPath()}.`,
      );
    else if (match[2] !== undefined && !skill.headings.has(match[2]))
      fail(
        link,
        "UNRESOLVED_SKILL_LINK",
        `Skill link ${link.target}: ${match[1]} has no heading "${match[2]}".`,
      );
  }
  return { diagnostics, skills, appliesLinks, dangling };
}

const skillPinPattern = /^([A-Za-z0-9][A-Za-z0-9_.-]*)@([0-9a-f]{7,40})$/;

/** A git query's outcome: it answered yes or no, or git itself could not run. */
type GitAnswer =
  | { readonly kind: "yes" }
  | { readonly kind: "no" }
  | { readonly kind: "failed"; readonly reason: string };

function git(directory: string, args: readonly string[]): Promise<GitAnswer> {
  return new Promise((done) => {
    execFile(
      "git",
      ["-C", directory, ...args],
      { timeout: 10_000 },
      (error) => {
        if (error === null) done({ kind: "yes" });
        else if (typeof error.code === "number" && !error.killed)
          done({ kind: "no" });
        else
          done({
            kind: "failed",
            reason: error.killed ? "timed out" : error.message,
          });
      },
    );
  });
}

/** Epic skill pin findings: errors fail check, warnings are reported only. */
export interface EpicSkillPinFindings {
  readonly diagnostics: RepositoryDiagnostic[];
  readonly warnings: RepositoryDiagnostic[];
}

/**
 * Check each Epic's `skill LIBRARY@REVISION` pin.
 *
 * Details: the canonical NAME is the library, the folder name of a root of the
 * `skills` array (`workflow` for `.../suites/workflow`); a skill installed in
 * a root (`<root>/NAME/SKILL.md`) is also accepted and resolves to that root.
 * REVISION must be a commit of the library's git repository. A library outside
 * git cannot be verified: a warning (`EPIC_SKILL_PIN_UNVERIFIED`), not
 * silence. A repository with no `skills` configured has nothing to resolve
 * against, so its pins are not checked. Findings point at the `skill` line of
 * the Epic file.
 */
export async function validateEpicSkillPins(
  root: string,
  discovery: RepositoryDiscovery,
  config: WorkflowProjectConfig,
  cache?: LinkTargetCache,
): Promise<EpicSkillPinFindings> {
  // Positive git answers are memoized in the cache; a negative one is asked again every time.
  const gitAnswer = async (
    directory: string,
    args: readonly string[],
  ): Promise<GitAnswer> => {
    const key = `${directory}\u0000${args.join("\u0000")}`;
    if (cache?.gitAnswers.has(key)) return { kind: "yes" };
    const answer = await git(directory, args);
    if (cache && answer.kind === "yes") cache.gitAnswers.add(key);
    return answer;
  };
  const roots = (config.skills ?? []).map((skillsRoot) =>
    resolve(root, skillsRoot),
  );
  const findings: EpicSkillPinFindings = { diagnostics: [], warnings: [] };
  if (roots.length === 0) return findings;
  for (const { path, model, source } of discovery.epics) {
    if (model.skill === undefined) continue;
    const lineIndex = (source ?? "")
      .split("\n")
      .findIndex((line) => /^skill\s/.test(line));
    const line = lineIndex < 0 ? model.line : lineIndex + 1;
    const report = (code: string, message: string, warning = false) =>
      (warning ? findings.warnings : findings.diagnostics).push({
        filePath: path,
        line,
        code,
        message,
      });
    const pin = skillPinPattern.exec(model.skill.trim());
    if (!pin) {
      report(
        "EPIC_SKILL_PIN_MALFORMED",
        `Epic skill ${model.skill} must look like LIBRARY@REVISION: the folder name of a skills root, then a git commit of it.`,
      );
      continue;
    }
    const [, name, revision] = pin;
    let library = roots.find((candidate) => basename(candidate) === name);
    if (library === undefined)
      for (const candidate of roots)
        if (await isFile(join(candidate, name!, "SKILL.md"))) {
          library = candidate;
          break;
        }
    if (library === undefined) {
      report(
        "EPIC_SKILL_PIN_UNRESOLVED",
        `Epic skill ${model.skill}: no library ${name} (the folder name of a skills root) and no skill ${name} under ${(config.skills ?? []).join(", ")}.`,
      );
      continue;
    }
    // A commit found by cat-file already proves a git repository, so the rev-parse query runs only
    // when the commit query fails, to classify the failure. Same outcomes, one git process less.
    const found = await gitAnswer(library, [
      "cat-file",
      "-e",
      `${revision}^{commit}`,
    ]);
    const repository: GitAnswer =
      found.kind === "yes"
        ? found
        : await gitAnswer(library, ["rev-parse", "--git-dir"]);
    const commit = repository.kind === "yes" ? found : repository;
    if (repository.kind === "no")
      report(
        "EPIC_SKILL_PIN_UNVERIFIED",
        `Epic skill ${model.skill}: ${displayPath(root, library)} is not in a git repository, so revision ${revision} cannot be checked.`,
        true,
      );
    else if (commit.kind === "failed")
      report(
        "EPIC_SKILL_PIN_GIT_FAILED",
        `Epic skill ${model.skill}: git could not check revision ${revision} in ${displayPath(root, library)} (${commit.reason}).`,
        true,
      );
    else if (commit.kind === "no")
      report(
        "EPIC_SKILL_PIN_REVISION",
        `Epic skill ${model.skill}: revision ${revision} is not a commit of the git repository of ${displayPath(root, library)}.`,
      );
  }
  return findings;
}
