import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import { configureRecordsDir } from "./records-dir.js";
import { validateRepository } from "./repository-graph.js";
import {
  discoverRepositoryPaths,
  documentsOf,
  discoverRepositoryWithCheckedSnapshotReuse,
} from "./repository-discovery.js";
import {
  captureRepositorySourceSnapshot,
  discoverRepository,
  type RepositoryArtifactCodecObserver,
  type RepositoryDiagnostic,
  type RepositoryDiscovery,
  type RepositorySourceSnapshot,
} from "./repository.js";
import { compareRepositoryText } from "./repository-order.js";
import {
  readWorkflowProjectConfig,
  resolveLinkTargets,
  validateEpicSkillPins,
  workflowConfigPath,
  type LinkTargetCache,
  type LinkTargetResolution,
  type WorkflowProjectConfig,
} from "./workflow-link-targets.js";
import { checkDocuments } from "./workflow-documents.js";
import {
  epicNoteLinks,
  noteProseReferenceWarnings,
  codeSpanLinkWarnings,
  validateProseReferences,
  workflowLinks,
  type WorkflowLink,
} from "./workflow-links.js";

export type { RepositoryArtifactCodecObserver } from "./repository-discovery.js";

/** Stable, structured result of checking one discovered repository snapshot. */
export interface RepositoryCheckResult {
  readonly ok: boolean;
  readonly diagnostics: readonly RepositoryDiagnostic[];
}

declare const checkedRepositorySnapshotBrand: unique symbol;

/** A checked discovery together with the complete result that admitted it. */
export interface CheckedRepositorySnapshot {
  readonly discovery: RepositoryDiscovery;
  readonly result: RepositoryCheckResult;
  readonly [checkedRepositorySnapshotBrand]: true;
}

interface CheckedRepositorySnapshotData {
  readonly discovery: RepositoryDiscovery;
  readonly result: RepositoryCheckResult;
  readonly sourceSnapshot: RepositorySourceSnapshot;
  readonly links?: CheckedRepositoryLinks;
}

/** The link index and its filesystem resolution from one full check. */
export interface CheckedRepositoryLinks {
  readonly records: readonly WorkflowLink[];
  readonly targets: LinkTargetResolution;
  /** The decoded project config, for views that need the declared kinds and areas. */
  readonly config: WorkflowProjectConfig;
  readonly configDiagnostics: readonly RepositoryDiagnostic[];
  /** Findings that do not fail check, such as an Epic pin to a library outside git. */
  readonly warnings: readonly RepositoryDiagnostic[];
  /** The warnings that are dangling links in Epic notes; an edit may not add one. */
  readonly noteLinkWarnings: readonly RepositoryDiagnostic[];
  /**
   * Repository files outside the records folder that the repository-level passes read: the project
   * config, each code link's file, and each skill entry file a link or Epic pin names. Sorted,
   * repository-relative, and always inside the repository.
   */
  readonly observedPaths: readonly string[];
}

const checkedSnapshots = new WeakMap<object, CheckedRepositorySnapshotData>();
const checkedImmutableValues = new WeakSet<object>();

function immutableMap(
  value: Map<unknown, unknown>,
  seen: WeakMap<object, object>,
): Map<unknown, unknown> {
  const target = new Map<unknown, unknown>();
  let proxy: Map<unknown, unknown>;
  proxy = new Proxy(target, {
    get(map, property) {
      if (property === "set" || property === "delete" || property === "clear") {
        return () => {
          throw new TypeError("Checked repository maps are immutable.");
        };
      }
      if (property === "forEach") {
        return (
          callback: (
            value: unknown,
            key: unknown,
            map: Map<unknown, unknown>,
          ) => void,
          thisArg?: unknown,
        ) =>
          map.forEach((entry, key) =>
            callback.call(thisArg, entry, key, proxy),
          );
      }
      if (property === "valueOf") return () => proxy;
      const member = Reflect.get(map, property, map) as unknown;
      return typeof member === "function" ? member.bind(map) : member;
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
  });
  seen.set(value, proxy);
  for (const [key, entry] of value) {
    target.set(freezeTree(key, seen), freezeTree(entry, seen));
  }
  Object.freeze(target);
  Object.freeze(proxy);
  checkedImmutableValues.add(proxy);
  return proxy;
}

function immutableSet(
  value: Set<unknown>,
  seen: WeakMap<object, object>,
): Set<unknown> {
  const target = new Set<unknown>();
  let proxy: Set<unknown>;
  proxy = new Proxy(target, {
    get(set, property) {
      if (property === "add" || property === "delete" || property === "clear") {
        return () => {
          throw new TypeError("Checked repository sets are immutable.");
        };
      }
      if (property === "forEach") {
        return (
          callback: (
            value: unknown,
            valueAgain: unknown,
            set: Set<unknown>,
          ) => void,
          thisArg?: unknown,
        ) =>
          set.forEach((entry) => callback.call(thisArg, entry, entry, proxy));
      }
      if (property === "valueOf") return () => proxy;
      const member = Reflect.get(set, property, set) as unknown;
      return typeof member === "function" ? member.bind(set) : member;
    },
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
  });
  seen.set(value, proxy);
  for (const entry of value) target.add(freezeTree(entry, seen));
  Object.freeze(target);
  Object.freeze(proxy);
  checkedImmutableValues.add(proxy);
  return proxy;
}

function freezeTree<T>(value: T, seen = new WeakMap<object, object>()): T {
  if (typeof value !== "object" || value === null) return value;
  const previous = seen.get(value);
  if (previous) return previous as T;
  if (checkedImmutableValues.has(value)) {
    seen.set(value, value);
    return value;
  }
  if (value instanceof Map) return immutableMap(value, seen) as T;
  if (value instanceof Set) return immutableSet(value, seen) as T;

  seen.set(value, value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const entry = freezeTree(value[index], seen);
      if (entry !== value[index]) value[index] = entry;
    }
  } else {
    for (const property of Reflect.ownKeys(value)) {
      const original = Reflect.get(value, property);
      const frozen = freezeTree(original, seen);
      if (frozen !== original && !Reflect.set(value, property, frozen)) {
        throw new TypeError(
          `Cannot freeze checked repository property ${String(property)}.`,
        );
      }
    }
  }
  Object.freeze(value);
  checkedImmutableValues.add(value);
  return value;
}

/** @internal Keeps the checked snapshot's nested collections immutable at runtime. */
export function freezeCheckedRepositoryValue<T>(value: T): T {
  return freezeTree(value);
}

function compareDiagnostics(
  left: RepositoryDiagnostic,
  right: RepositoryDiagnostic,
): number {
  return (
    compareRepositoryText(left.filePath, right.filePath) ||
    left.line - right.line ||
    compareRepositoryText(left.code, right.code)
  );
}

/**
 * Aggregate artifact and graph validation with diagnostics supplied by repository-level checks,
 * such as the project config and link-target checks.
 */
export function buildRepositoryCheckResult(
  discovery: RepositoryDiscovery,
  repositoryDiagnostics: readonly RepositoryDiagnostic[] = [],
): RepositoryCheckResult {
  return buildRepositoryCheckResultFromValidation(
    discovery,
    validateRepository(discovery),
    repositoryDiagnostics,
  );
}

/** Combine cached or incrementally recomputed graph diagnostics with artifact diagnostics. */
export function buildRepositoryCheckResultFromValidation(
  discovery: RepositoryDiscovery,
  validationDiagnostics: readonly RepositoryDiagnostic[],
  repositoryDiagnostics: readonly RepositoryDiagnostic[] = [],
): RepositoryCheckResult {
  const diagnostics = [...validationDiagnostics, ...repositoryDiagnostics].sort(
    compareDiagnostics,
  );
  return { ok: diagnostics.length === 0, diagnostics };
}

export type RepositorySnapshotValidator = (
  discovery: RepositoryDiscovery,
  changedArtifacts?: RepositoryDiscovery,
) => readonly RepositoryDiagnostic[];

function isNodeError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function assertRootDirectory(root: string): Promise<void> {
  let details;
  try {
    details = await lstat(root);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      throw new Error(`Repository root does not exist: ${root}`);
    }
    throw error;
  }
  if (details.isSymbolicLink() || !details.isDirectory()) {
    throw new Error(`Repository root must be a real directory: ${root}`);
  }
}

function registerCheckedRepositorySnapshot(
  discovery: RepositoryDiscovery,
  result: RepositoryCheckResult,
  sourceSnapshot: RepositorySourceSnapshot,
  links?: CheckedRepositoryLinks,
  freeze = true,
): CheckedRepositorySnapshot {
  const stableDiscovery = freeze
    ? freezeCheckedRepositoryValue(discovery)
    : discovery;
  const stableResult = freeze ? freezeCheckedRepositoryValue(result) : result;
  // Captured source snapshots are already opaque and deeply immutable; preserving identity is
  // required for the repository-discovery registry to verify the snapshot's origin.
  const stableSourceSnapshot = sourceSnapshot;
  const snapshot = Object.freeze({
    discovery: stableDiscovery,
    result: stableResult,
  }) as unknown as CheckedRepositorySnapshot;
  checkedSnapshots.set(
    snapshot,
    Object.freeze({
      discovery: stableDiscovery,
      result: stableResult,
      sourceSnapshot: stableSourceSnapshot,
      ...(links === undefined ? {} : { links }),
    }),
  );
  return snapshot;
}

/**
 * The links a full check resolved: record links, code and skill link
 * resolution, and the project config's diagnostics.
 *
 * When to use: `wk refs` and `wk status`, so the link index is
 * built once per check. Absent for snapshots from the incremental proposed
 * check, which does not resolve code and skill links.
 */
export function readCheckedRepositoryLinks(
  checked: CheckedRepositorySnapshot,
): CheckedRepositoryLinks | undefined {
  return checkedSnapshots.get(checked)?.links;
}

/** Check a caller-captured source snapshot. */
export async function checkRepositoryWithSourceSnapshot(
  rootDirectory: string,
  sourceSnapshot: RepositorySourceSnapshot,
  observer?: RepositoryArtifactCodecObserver,
  options: {
    readonly validate?: RepositorySnapshotValidator;
    readonly linkCache?: LinkTargetCache;
  } = {},
): Promise<CheckedRepositorySnapshot> {
  configureRecordsDir(rootDirectory);
  return checkRepositoryWithSourceSnapshotInternal(
    rootDirectory,
    sourceSnapshot,
    observer,
    options,
  );
}

async function checkRepositoryWithSourceSnapshotInternal(
  rootDirectory: string,
  sourceSnapshot: RepositorySourceSnapshot,
  observer?: RepositoryArtifactCodecObserver,
  options: {
    readonly validate?: RepositorySnapshotValidator;
    /** A one-shot check keeps its result unfrozen and uncopied; nothing else reads it. */
    readonly oneShot?: boolean;
    readonly linkCache?: LinkTargetCache;
  } = {},
  reuse?: CheckedRepositorySnapshotData,
): Promise<CheckedRepositorySnapshot> {
  configureRecordsDir(rootDirectory);
  const root = resolve(rootDirectory);
  await assertRootDirectory(root);
  const discovery = reuse
    ? await discoverRepositoryWithCheckedSnapshotReuse(
        root,
        sourceSnapshot,
        reuse.sourceSnapshot,
        reuse.discovery,
        observer,
      )
    : await discoverRepository(root, sourceSnapshot, observer, {
        copyModels: !options.oneShot,
      });
  const level = await repositoryLevelChecks(root, discovery, options.linkCache);
  const result = options.validate
    ? buildRepositoryCheckResultFromValidation(
        discovery,
        options.validate(discovery),
        level.repositoryDiagnostics,
      )
    : buildRepositoryCheckResult(discovery, level.repositoryDiagnostics);
  return registerCheckedRepositorySnapshot(
    discovery,
    result,
    sourceSnapshot,
    level.links,
    !options.oneShot,
  );
}

interface RepositoryLevelChecks {
  /** Config, non-note link-target and skill-pin diagnostics: findings no artifact validator makes. */
  readonly repositoryDiagnostics: readonly RepositoryDiagnostic[];
  readonly links: CheckedRepositoryLinks;
}

function observedRepositoryPaths(
  root: string,
  config: WorkflowProjectConfig,
  records: readonly WorkflowLink[],
  discovery: RepositoryDiscovery,
): readonly string[] {
  const paths = new Set<string>([workflowConfigPath()]);
  const skillNames = new Set<string>();
  for (const link of records) {
    if (link.kind === "code") {
      const file = /^code:([^#:?]+)/.exec(link.target)?.[1];
      if (file !== undefined) paths.add(file);
    } else if (link.kind === "skill") {
      const name = /^skill:([^#]+)/.exec(link.target)?.[1];
      if (name !== undefined) skillNames.add(name);
    }
  }
  for (const { model } of discovery.epics) {
    const name = model.skill?.trim().split("@")[0];
    if (name) skillNames.add(name);
  }
  for (const skillsRoot of config.skills ?? [])
    for (const name of skillNames) paths.add(`${skillsRoot}/${name}/SKILL.md`);
  // Absolute, so a skills root outside the repository is observed too.
  return [...new Set([...paths].map((path) => resolve(root, path)))].sort(
    compareRepositoryText,
  );
}

/**
 * The passes that read beyond the artifact graph: project config, code and skill links, Epic skill
 * pins and prose references. A full check and an incremental update both run exactly these, so their
 * diagnostics cannot drift apart. A cache, when given, only avoids re-reading unchanged files.
 */
async function repositoryLevelChecks(
  root: string,
  discovery: RepositoryDiscovery,
  cache?: LinkTargetCache,
): Promise<RepositoryLevelChecks> {
  const projectConfig = await readWorkflowProjectConfig(root, cache);
  // Start the Epic pin checks (git processes) before the synchronous link index; they need only the
  // discovery and the config, so their wait overlaps that work. Awaited below, in the same order.
  const pinChecks = validateEpicSkillPins(
    root,
    discovery,
    projectConfig.config,
    cache,
  );
  pinChecks.catch(() => undefined);
  const records = workflowLinks(discovery);
  const linkTargets = await resolveLinkTargets(
    root,
    records,
    projectConfig.config,
    cache,
  );
  const pins = await pinChecks;
  const documents = checkDocuments(discovery, records, projectConfig.config);
  const targets: LinkTargetResolution = {
    ...linkTargets,
    diagnostics: [...linkTargets.diagnostics, ...documents.linkDiagnostics],
    dangling: [...linkTargets.dangling, ...documents.dangling],
  };
  const noteLines = new Set(
    epicNoteLinks(discovery).map(
      ({ filePath, line }) => `${filePath}\u0000${line}`,
    ),
  );
  const inNote = ({ filePath, line }: RepositoryDiagnostic) =>
    noteLines.has(`${filePath}\u0000${line}`);
  const repositoryDiagnostics = [
    ...projectConfig.diagnostics,
    ...targets.diagnostics.filter((diagnostic) => !inNote(diagnostic)),
    ...documents.diagnostics,
    ...pins.diagnostics,
  ];
  const noteLinkWarnings = [
    ...noteProseReferenceWarnings(discovery),
    ...targets.diagnostics.filter(inNote),
  ].sort(compareDiagnostics);
  const warnings = [
    ...pins.warnings,
    ...noteLinkWarnings,
    ...codeSpanLinkWarnings(discovery),
  ].sort(compareDiagnostics);
  return {
    repositoryDiagnostics,
    links: {
      records,
      targets,
      config: projectConfig.config,
      configDiagnostics: projectConfig.diagnostics,
      warnings,
      noteLinkWarnings,
      observedPaths: observedRepositoryPaths(
        root,
        projectConfig.config,
        records,
        discovery,
      ),
    },
  };
}

/** @internal Check a proposed snapshot against a previously admitted snapshot. */
export async function checkProposedRepositoryWithSourceSnapshot(
  rootDirectory: string,
  sourceSnapshot: RepositorySourceSnapshot,
  previousCheckedSnapshot: CheckedRepositorySnapshot,
  observer?: RepositoryArtifactCodecObserver,
  options: {
    readonly validate?: RepositorySnapshotValidator;
  } = {},
): Promise<CheckedRepositorySnapshot> {
  configureRecordsDir(rootDirectory);
  const previous = readCheckedRepositorySnapshot(previousCheckedSnapshot);
  return checkRepositoryWithSourceSnapshotInternal(
    rootDirectory,
    sourceSnapshot,
    observer,
    options,
    previous,
  );
}

function mergeChangedArtifacts<T extends { readonly path: string }>(
  previous: readonly T[],
  changed: readonly T[],
  changedPaths: ReadonlySet<string>,
): readonly T[] {
  return [
    ...previous.filter(({ path }) => !changedPaths.has(path)),
    ...changed,
  ].sort((left, right) => compareRepositoryText(left.path, right.path));
}

/** Update a checked workspace snapshot from explicit file events without rediscovering the root. */
export async function updateRepositoryWithSourceSnapshot(
  rootDirectory: string,
  sourceSnapshot: RepositorySourceSnapshot,
  previousCheckedSnapshot: CheckedRepositorySnapshot,
  changedPaths: readonly string[],
  observer?: RepositoryArtifactCodecObserver,
  options: {
    readonly validate?: RepositorySnapshotValidator;
    readonly linkCache?: LinkTargetCache;
  } = {},
): Promise<CheckedRepositorySnapshot> {
  configureRecordsDir(rootDirectory);
  const root = resolve(rootDirectory);
  await assertRootDirectory(root);
  const previous = readCheckedRepositorySnapshot(previousCheckedSnapshot);
  if (!previous)
    throw new TypeError(
      "Workspace update needs a checked repository snapshot.",
    );
  const changed = new Set(changedPaths);
  const updated = await discoverRepositoryPaths(
    root,
    sourceSnapshot,
    changedPaths,
    observer,
  );
  const discovery: RepositoryDiscovery = {
    plans: mergeChangedArtifacts(
      previous.discovery.plans,
      updated.plans,
      changed,
    ),
    epics: mergeChangedArtifacts(
      previous.discovery.epics,
      updated.epics,
      changed,
    ),
    logs: mergeChangedArtifacts(previous.discovery.logs, updated.logs, changed),
    phases: mergeChangedArtifacts(
      previous.discovery.phases,
      updated.phases,
      changed,
    ),
    specs: mergeChangedArtifacts(
      previous.discovery.specs,
      updated.specs,
      changed,
    ),
    documents: mergeChangedArtifacts(
      documentsOf(previous.discovery),
      documentsOf(updated),
      changed,
    ),
  };
  // The repository-level passes are recomputed whole: they read the config, code, skill and pin
  // files that a record edit does not name, so a partial recomputation could keep a stale finding.
  // Prose references are the one pass the incremental validator does not carry.
  const level = await repositoryLevelChecks(root, discovery, options.linkCache);
  const repositoryDiagnostics = options.validate
    ? [...level.repositoryDiagnostics, ...validateProseReferences(discovery)]
    : level.repositoryDiagnostics;
  const result = options.validate
    ? buildRepositoryCheckResultFromValidation(
        discovery,
        options.validate(discovery, updated),
        repositoryDiagnostics,
      )
    : buildRepositoryCheckResult(discovery, repositoryDiagnostics);
  return registerCheckedRepositorySnapshot(
    discovery,
    result,
    sourceSnapshot,
    level.links,
  );
}

/**
 * Discover and check one repository for a one-shot command such as `wk check`. Same result as
 * `checkRepositoryWithDiscovery`; the snapshot is not frozen because the process ends after it.
 */
export async function checkRepositoryOnce(
  rootDirectory: string,
  observer?: RepositoryArtifactCodecObserver,
): Promise<CheckedRepositorySnapshot> {
  configureRecordsDir(rootDirectory);
  const root = resolve(rootDirectory);
  await assertRootDirectory(root);
  const sourceSnapshot = await captureRepositorySourceSnapshot(root);
  return checkRepositoryWithSourceSnapshotInternal(
    root,
    sourceSnapshot,
    observer,
    {
      oneShot: true,
    },
  );
}

/** Discover and check one repository snapshot. */
export async function checkRepositoryWithDiscovery(
  rootDirectory: string,
  observer?: RepositoryArtifactCodecObserver,
): Promise<CheckedRepositorySnapshot> {
  configureRecordsDir(rootDirectory);
  const root = resolve(rootDirectory);
  await assertRootDirectory(root);
  const sourceSnapshot = await captureRepositorySourceSnapshot(root);
  return checkRepositoryWithSourceSnapshot(root, sourceSnapshot, observer);
}

/** Discover and check a repository. */
export async function checkRepository(
  rootDirectory: string,
  observer?: RepositoryArtifactCodecObserver,
): Promise<RepositoryCheckResult> {
  return (await checkRepositoryWithDiscovery(rootDirectory, observer)).result;
}

/** Read a snapshot only if the check boundary minted its handle. */
export function readCheckedRepositorySnapshot(
  value: unknown,
): CheckedRepositorySnapshotData | undefined {
  return typeof value === "object" && value !== null
    ? checkedSnapshots.get(value)
    : undefined;
}
