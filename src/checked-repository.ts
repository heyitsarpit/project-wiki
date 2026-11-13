import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { validateRepository } from "./repository-graph.js";
import {
  discoverRepositoryPaths,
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
  type LinkTargetResolution,
} from "./workflow-link-targets.js";
import {
  epicNoteLinks,
  noteProseReferenceWarnings,
  workflowLinks,
  type WorkflowLink,
} from "./workflow-links.js";
import { cmd } from "./workflow-cli/program.js";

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
  readonly specIndex: CheckedSpecIndexState;
  readonly links?: CheckedRepositoryLinks;
}

/** The link index and its filesystem resolution from one full check. */
export interface CheckedRepositoryLinks {
  readonly records: readonly WorkflowLink[];
  readonly targets: LinkTargetResolution;
  readonly configDiagnostics: readonly RepositoryDiagnostic[];
  /** Findings that do not fail check, such as an Epic pin to a library outside git. */
  readonly warnings: readonly RepositoryDiagnostic[];
  /** The warnings that are dangling links in Epic notes; an edit may not add one. */
  readonly noteLinkWarnings: readonly RepositoryDiagnostic[];
}

interface CheckedSpecIndexState {
  readonly status: "valid" | "stale" | "missing" | "not-regular";
  readonly entryType:
    | "regular"
    | "missing"
    | "symbolic-link"
    | "directory"
    | "other";
  readonly expectedPaths: readonly string[];
  readonly expectedContents: string;
  readonly actualContents?: string;
}

interface CheckedSpecIndexResult {
  readonly state: CheckedSpecIndexState;
  readonly diagnostic?: RepositoryDiagnostic;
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
 * such as the filesystem-backed workflow/spec.index check.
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

async function checkSpecIndex(
  root: string,
  discoveredPaths: readonly string[],
  overlayContents?: string,
): Promise<CheckedSpecIndexResult> {
  const indexPath = join(root, "workflow/spec.index");
  const expectedPaths = [...discoveredPaths].sort(compareRepositoryText);
  const expectedContents = expectedPaths.length
    ? `${expectedPaths.join("\n")}\n`
    : "";
  let details;
  let invalidParent = false;
  try {
    const parent = await lstat(join(root, "workflow"));
    invalidParent = parent.isSymbolicLink() || !parent.isDirectory();
    details = invalidParent ? parent : await lstat(indexPath);
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      if (overlayContents !== undefined) {
        const status = overlayContents === expectedContents ? "valid" : "stale";
        return {
          state: {
            status,
            entryType: "missing",
            expectedPaths,
            expectedContents,
            actualContents: overlayContents,
          },
          ...(status === "valid"
            ? {}
            : {
                diagnostic: {
                  filePath: "workflow/spec.index",
                  line: 1,
                  code: "SPEC_INDEX_STALE",
                  message: `workflow/spec.index does not match discovered .spec paths; run ${cmd("index")}.`,
                },
              }),
        };
      }
      return {
        state: {
          status: "missing",
          entryType: "missing",
          expectedPaths,
          expectedContents,
        },
        diagnostic: {
          filePath: "workflow/spec.index",
          line: 1,
          code: "SPEC_INDEX_MISSING",
          message: `workflow/spec.index is missing; run ${cmd("index")}.`,
        },
      };
    }
    throw error;
  }
  if (invalidParent || details.isSymbolicLink() || !details.isFile()) {
    const entryType = details.isSymbolicLink()
      ? "symbolic-link"
      : details.isDirectory()
        ? "directory"
        : "other";
    return {
      state: {
        status: "not-regular",
        entryType,
        expectedPaths,
        expectedContents,
      },
      diagnostic: {
        filePath: "workflow/spec.index",
        line: 1,
        code: "SPEC_INDEX_NOT_REGULAR",
        message: "workflow/spec.index must be a regular file.",
      },
    };
  }

  const currentContents =
    overlayContents ?? (await readFile(indexPath, "utf8"));
  if (currentContents !== expectedContents) {
    return {
      state: {
        status: "stale",
        entryType: "regular",
        expectedPaths,
        expectedContents,
        actualContents: currentContents,
      },
      diagnostic: {
        filePath: "workflow/spec.index",
        line: 1,
        code: "SPEC_INDEX_STALE",
        message: `workflow/spec.index does not match discovered .spec paths; run ${cmd("index")}.`,
      },
    };
  }
  return {
    state: {
      status: "valid",
      entryType: "regular",
      expectedPaths,
      expectedContents,
      actualContents: currentContents,
    },
  };
}

function registerCheckedRepositorySnapshot(
  discovery: RepositoryDiscovery,
  result: RepositoryCheckResult,
  sourceSnapshot: RepositorySourceSnapshot,
  specIndex: CheckedSpecIndexState,
  links?: CheckedRepositoryLinks,
): CheckedRepositorySnapshot {
  const stableDiscovery = freezeCheckedRepositoryValue(discovery);
  const stableResult = freezeCheckedRepositoryValue(result);
  // Captured source snapshots are already opaque and deeply immutable; preserving identity is
  // required for the repository-discovery registry to verify the snapshot's origin.
  const stableSourceSnapshot = sourceSnapshot;
  const stableSpecIndex = freezeCheckedRepositoryValue(specIndex);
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
      specIndex: stableSpecIndex,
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

/** Check a caller-captured source snapshot and its filesystem-backed workflow/spec.index. */
export async function checkRepositoryWithSourceSnapshot(
  rootDirectory: string,
  sourceSnapshot: RepositorySourceSnapshot,
  observer?: RepositoryArtifactCodecObserver,
  options: {
    readonly specIndexContents?: string;
    readonly validate?: RepositorySnapshotValidator;
  } = {},
): Promise<CheckedRepositorySnapshot> {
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
    readonly specIndexContents?: string;
    readonly validate?: RepositorySnapshotValidator;
  } = {},
  reuse?: CheckedRepositorySnapshotData,
): Promise<CheckedRepositorySnapshot> {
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
    : await discoverRepository(root, sourceSnapshot, observer);
  const specIndex = await checkSpecIndex(
    root,
    discovery.specs.map(({ path }) => path),
    options.specIndexContents,
  );
  const projectConfig = await readWorkflowProjectConfig(root);
  const records = workflowLinks(discovery);
  const linkTargets = await resolveLinkTargets(
    root,
    records,
    projectConfig.config,
  );
  const pins = await validateEpicSkillPins(
    root,
    discovery,
    projectConfig.config,
  );
  const noteLines = new Set(
    epicNoteLinks(discovery).map(
      ({ filePath, line }) => `${filePath}\u0000${line}`,
    ),
  );
  const inNote = ({ filePath, line }: RepositoryDiagnostic) =>
    noteLines.has(`${filePath}\u0000${line}`);
  const repositoryDiagnostics = [
    ...(specIndex.diagnostic ? [specIndex.diagnostic] : []),
    ...projectConfig.diagnostics,
    ...linkTargets.diagnostics.filter((diagnostic) => !inNote(diagnostic)),
    ...pins.diagnostics,
  ];
  const noteLinkWarnings = [
    ...noteProseReferenceWarnings(discovery),
    ...linkTargets.diagnostics.filter(inNote),
  ].sort(compareDiagnostics);
  const warnings = [...pins.warnings, ...noteLinkWarnings].sort(
    compareDiagnostics,
  );
  const result = options.validate
    ? buildRepositoryCheckResultFromValidation(
        discovery,
        options.validate(discovery),
        repositoryDiagnostics,
      )
    : buildRepositoryCheckResult(discovery, repositoryDiagnostics);
  return registerCheckedRepositorySnapshot(
    discovery,
    result,
    sourceSnapshot,
    specIndex.state,
    {
      records,
      targets: linkTargets,
      configDiagnostics: projectConfig.diagnostics,
      warnings,
      noteLinkWarnings,
    },
  );
}

/** @internal Check a proposed snapshot against a previously admitted snapshot. */
export async function checkProposedRepositoryWithSourceSnapshot(
  rootDirectory: string,
  sourceSnapshot: RepositorySourceSnapshot,
  previousCheckedSnapshot: CheckedRepositorySnapshot,
  observer?: RepositoryArtifactCodecObserver,
  options: {
    readonly specIndexContents?: string;
    readonly validate?: RepositorySnapshotValidator;
  } = {},
): Promise<CheckedRepositorySnapshot> {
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
    readonly specIndexContents?: string;
    readonly validate?: RepositorySnapshotValidator;
  } = {},
): Promise<CheckedRepositorySnapshot> {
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
  };
  const specMembershipChanged = changedPaths.some(
    (path) =>
      path.endsWith(".spec") &&
      previous.sourceSnapshot.contents.has(path) !==
        sourceSnapshot.contents.has(path),
  );
  const specIndexChanged = changedPaths.includes("workflow/spec.index");
  let specIndexState = previous.specIndex;
  let repositoryDiagnostics = previous.result.diagnostics.filter(
    (diagnostic) => diagnostic.filePath === "workflow/spec.index",
  );
  if (specMembershipChanged || specIndexChanged) {
    const expectedSpecs = new Set(previous.specIndex.expectedPaths);
    if (specMembershipChanged) {
      for (const path of changedPaths) {
        if (!path.endsWith(".spec")) continue;
        if (sourceSnapshot.contents.has(path)) expectedSpecs.add(path);
        else expectedSpecs.delete(path);
      }
    }
    const specIndex = await checkSpecIndex(
      root,
      [...expectedSpecs],
      options.specIndexContents,
    );
    specIndexState = specIndex.state;
    repositoryDiagnostics = specIndex.diagnostic ? [specIndex.diagnostic] : [];
  }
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
    specIndexState,
  );
}

/** Discover and check one repository snapshot, including its filesystem-backed workflow/spec.index. */
export async function checkRepositoryWithDiscovery(
  rootDirectory: string,
  observer?: RepositoryArtifactCodecObserver,
): Promise<CheckedRepositorySnapshot> {
  const root = resolve(rootDirectory);
  await assertRootDirectory(root);
  const sourceSnapshot = await captureRepositorySourceSnapshot(root);
  return checkRepositoryWithSourceSnapshot(root, sourceSnapshot, observer);
}

/** Discover and check a repository, including its filesystem-backed workflow/spec.index. */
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
