import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join, dirname } from "node:path";

import { checkRepositoryWithDiscovery } from "../../checked-repository.js";
import type { RepositoryDiagnostic } from "../../repository.js";
import { WorkflowWorkspace } from "../../workflow-workspace.js";

/**
 * Differential oracle for the incremental workspace path.
 *
 * A random trace edits records, config and code files on disk. After every step the daemon's
 * incremental result (`snapshot.result`, reached through `reconcileFromDisk` or `updateFiles`) must
 * equal a fresh full check of the same disk state. Overlay checks (unsaved editor buffers) must
 * equal a full check of the same text written to disk.
 */

export interface ParityRandom {
  int(maxExclusive: number): number;
  bool(): boolean;
  pick<T>(items: readonly T[]): T;
}

export function seededParityRandom(seed: number): ParityRandom {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (maxExclusive: number) => Math.floor(next() * maxExclusive);
  return {
    int,
    bool: () => next() < 0.5,
    pick: <T>(items: readonly T[]): T => items[int(items.length)]!,
  };
}

const FIXTURE = new URL("../../../examples/kitchen-sink/", import.meta.url);

/** Records the traces may edit; the last three start absent. */
const RECORD_FILES = [
  "wiki/plans/KitchenSink.plan",
  "wiki/specs/KitchenSink.spec",
  "wiki/tasks/KS/P1.task",
  "wiki/tasks/KS/log.task",
  "wiki/tasks/KS/epic.task",
  "wiki/tasks/Base/P1.task",
  "wiki/tasks/Base/epic.task",
  "wiki/specs/Extra.spec",
  "wiki/plans/Extra.plan",
  "wiki/tasks/Extra/P1.task",
] as const;

const EPIC_FILES = ["wiki/tasks/KS/epic.task", "wiki/tasks/Base/epic.task"];
const SRC_FILES = [
  "src/queue.ts",
  "src/clock.ts",
  "src/backoff_policy.ts",
] as const;

const SKILL_FILES: Readonly<Record<string, string>> = {
  // to-spec applies watch-helper: a skill reached only through the metadata.applies chain.
  "skills/to-spec/SKILL.md":
    "---\nname: to-spec\nmetadata:\n  applies: [watch-helper]\n---\n# To spec\n\n## Steps\n\nBody.\n\n## Watch out for\n\nBody.\n",
  "skills/watch-helper/SKILL.md": "# Watch helper\n\n## Probe\n\nBody.\n",
  "skills/to-epic/SKILL.md": "# To epic\n\n## Return\n\nBody.\n",
  "skills/workflow/SKILL.md": "# Workflow\n\n## Intro\n\nBody.\n",
};

const WATCH_HELPER_VARIANTS = [
  "# Watch helper\n\n## Probe\n\nBody.\n",
  "# Watch helper\n\nNo probe heading.\n",
  undefined,
] as const;

const CONFIG_VARIANTS = [
  '{\n  "skills": ["skills"]\n}\n',
  "{}\n",
  '{"skills": ["missing"]}\n',
  '{"skills": ["skills", "other"]}\n',
  "not json\n",
  '{"skills": "skills"}\n',
] as const;

const REFERENCE_TOKENS = [
  "@plan.KitchenSink.O1",
  "@plan.KitchenSink.O2",
  "@plan.KitchenSink.O9",
  "@plan.KitchenSink.D1",
  "@plan.KitchenSink.{O1,O2}",
  "@plan.KitchenSink.Q1",
  "@plan.Missing.O1",
  "@plan.Extra.O1",
  "@spec.KitchenSink",
  "@spec.KitchenSink.R1",
  "@spec.KitchenSink.R9",
  "@spec.KitchenSink.I1",
  "@spec.Extra",
  "@task.KS.T2",
  "@task.KS.T9",
  "@task.Base.T1",
  "@task.Extra.T1",
  "@T1",
  "@T2",
  "@T4",
  "@T9",
  "@epic.KS",
  "@epic.Base",
  "@epic.Nope",
  "@R4",
  "@R9",
  "@V1",
  "@Q1",
  "@FB1",
  "@RK1",
  "@D1",
  "code:src/queue.ts",
  "code:src/queue.ts#nextDue",
  "code:src/queue.ts#missingSymbol",
  "code:src/queue.ts:9",
  "code:src/queue.ts:999",
  "code:src/clock.ts#systemClock",
  "code:src/clock.ts:5",
  "code:src/missing.ts",
  "code:src/missing.ts#x",
  "code:../outside.ts",
  "code:src/backoff_policy.ts#nextDelay",
  "skill:to-spec",
  "skill:to-spec#steps",
  "skill:to-spec#nope",
  "skill:to-epic#return",
  "skill:missing",
  "skill:missing#x",
  "skill:workflow#intro",
  "skill:workflow#missing",
  "skill:watch-helper#probe",
  "[the plan](@plan.KitchenSink.O1)",
  "[bad](@plan.KitchenSink.O9)",
  "[code](code:src/queue.ts#retry)",
  "[gone](code:src/gone.ts)",
  "[skill](skill:to-spec#steps)",
  "[@T2](@task.KS.T2)",
  "*@plan.KitchenSink.O1*",
  "**code:src/clock.ts**",
  "`@T1`",
  "@@T1",
  "@plan",
  "@",
  "code:",
  "skill:",
];

const LINE_TEMPLATES = [
  (token: string) => `    ${token}`,
  (token: string) => `Note: see ${token}.`,
  (token: string) => `    - ${token} is cited here`,
  (token: string) => `derives_from [${token}]`,
  (token: string) => `blocked_by [${token}]`,
  (token: string) => `realized_by ${token}`,
  (token: string) => `location ${token}`,
  (token: string) => `    The line that caps attempts: ${token}`,
];

const PIN_LINES = [
  "skill workflow@60e63c2",
  "skill workflow@HEAD",
  "skill workflow@",
  "skill missing@abc",
  "skill workflow",
  "skill to-spec@60e63c2",
  "skill nope@zz",
];

const SRC_LINES = [
  "export function nextDue() { return undefined; }",
  "export const MAX_ATTEMPTS = 5;",
  "export const systemClock = () => 0;",
  "// retry",
  "export function nextDelay(n: number) { return 200 + n * 0; }",
  "",
];

export interface ParityTraceOptions {
  readonly steps: number;
  /** Relative paths of the fixture the trace edits; defaults to examples/kitchen-sink. */
  readonly fixture?: URL;
}

export interface ParityTraceResult {
  readonly steps: number;
  readonly checks: number;
  readonly overlayChecks: number;
}

interface Edit {
  readonly label: string;
  readonly paths: readonly string[];
  readonly check: "update" | "reconcile" | "overlay" | "either";
}

/** Read the file's text, or undefined when absent. */
async function readOptional(path: string): Promise<string | undefined> {
  return existsSync(path) ? readFile(path, "utf8") : undefined;
}

async function writeText(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

async function writeOrRemove(
  path: string,
  text: string | undefined,
): Promise<void> {
  if (text === undefined) {
    if (existsSync(path)) await unlink(path);
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

function mutateLines(
  random: ParityRandom,
  text: string,
  tokenOf: () => string,
): { readonly label: string; readonly text: string } {
  const lines = text.split("\n");
  const kind = random.int(4);
  if (kind === 0 || lines.length < 2) {
    const index = random.int(lines.length + 1);
    const template = random.pick(LINE_TEMPLATES);
    lines.splice(index, 0, template(tokenOf()));
    return { label: `insert line ${index}`, text: lines.join("\n") };
  }
  if (kind === 1) {
    const index = random.int(lines.length);
    lines.splice(index, 1);
    return { label: `delete line ${index}`, text: lines.join("\n") };
  }
  // Replace one reference-looking span on a random line that has one.
  const candidates = lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => /@|code:|skill:/.test(line));
  if (candidates.length === 0) {
    const index = random.int(lines.length);
    lines.splice(index, 0, `    ${tokenOf()}`);
    return { label: `insert token line ${index}`, text: lines.join("\n") };
  }
  const { line, index } = random.pick(candidates);
  const spans = [...line.matchAll(/@[^\s\]),;]*|code:\S*|skill:\S*/g)];
  if (spans.length === 0) {
    lines[index] = `${line} ${tokenOf()}`;
    return { label: `append token to line ${index}`, text: lines.join("\n") };
  }
  const span = random.pick(spans);
  const start = span.index!;
  lines[index] =
    line.slice(0, start) + tokenOf() + line.slice(start + span[0].length);
  return { label: `replace span on line ${index}`, text: lines.join("\n") };
}

function describeEdit(edit: Edit): string {
  return `${edit.label} [${edit.paths.join(", ")}] check=${edit.check}`;
}

/** Canonical, order-independent form of a diagnostic list for comparison. */
export function canonicalDiagnostics(
  diagnostics: readonly RepositoryDiagnostic[],
): string[] {
  return diagnostics
    .map((diagnostic) =>
      JSON.stringify(
        Object.fromEntries(
          Object.entries(diagnostic).sort(([left], [right]) =>
            left.localeCompare(right),
          ),
        ),
      ),
    )
    .sort();
}

export async function runIncrementalParityTrace(
  random: ParityRandom,
  sandboxRoot: string,
  options: ParityTraceOptions,
): Promise<ParityTraceResult> {
  const root = await mkdtemp(join(sandboxRoot, "parity-"));
  const fixture = options.fixture ?? FIXTURE;
  const history: string[] = [];
  let checks = 0;
  let overlayChecks = 0;
  let workspace: WorkflowWorkspace | undefined;
  try {
    await cp(fixture, root, { recursive: true });
    for (const [path, text] of Object.entries(SKILL_FILES))
      await writeOrRemove(join(root, path), text);
    const baseline = new Map<string, string | undefined>();
    for (const path of [...RECORD_FILES, ...SRC_FILES, "wiki/config.json"])
      baseline.set(path, await readOptional(join(root, path)));
    await writeOrRemove(join(root, "wiki/config.json"), CONFIG_VARIANTS[0]);
    baseline.set("wiki/config.json", CONFIG_VARIANTS[0]);

    workspace = await WorkflowWorkspace.open(root);
    await assertParity(root, workspace, history, "open");
    checks += 1;

    for (let step = 0; step < options.steps; step += 1) {
      const edit = await nextEdit(random, root, baseline);
      history.push(describeEdit(edit));
      if (edit.check === "overlay") {
        overlayChecks += 1;
        await assertOverlayParity(
          root,
          workspace,
          edit.paths[0]!,
          random,
          history,
        );
        continue;
      }
      const useUpdate =
        edit.check === "update" || (edit.check === "either" && random.bool());
      if (useUpdate) await workspace.updateFiles(edit.paths.slice());
      else await workspace.reconcileFromDisk();
      checks += 1;
      await assertParity(root, workspace, history, `step ${step}`);
    }
    return { steps: options.steps, checks, overlayChecks };
  } finally {
    workspace?.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function nextEdit(
  random: ParityRandom,
  root: string,
  baseline: ReadonlyMap<string, string | undefined>,
): Promise<Edit> {
  const roll = random.int(20);
  const tokenOf = () => random.pick(REFERENCE_TOKENS);
  if (roll === 0) {
    // Unsaved buffer over a record: the overlay path must match a disk-written check.
    const path = random.pick(
      RECORD_FILES.filter((p) => existsSync(join(root, p))),
    );
    return { label: `overlay ${path}`, paths: [path], check: "overlay" };
  }
  if (roll === 1) {
    const text = random.pick(CONFIG_VARIANTS);
    await writeText(join(root, "wiki/config.json"), text);
    return {
      label: `config ${JSON.stringify(text.trim())}`,
      paths: ["wiki/config.json"],
      check: "reconcile",
    };
  }
  if (roll === 19) {
    // A skill reached only through to-spec's applies chain: the daemon must see its edits too.
    const text = random.pick(WATCH_HELPER_VARIANTS);
    const path = "skills/watch-helper/SKILL.md";
    await writeOrRemove(join(root, path), text);
    return {
      label: `watch-helper ${text === undefined ? "removed" : JSON.stringify(text.trim())}`,
      paths: [path],
      check: "reconcile",
    };
  }
  if (roll === 2) {
    const path = random.pick(SRC_FILES);
    const current = await readOptional(join(root, path));
    if (current !== undefined && random.bool()) {
      await unlink(join(root, path));
      return { label: `delete ${path}`, paths: [path], check: "reconcile" };
    }
    const text = (current ?? "") + `\n${random.pick(SRC_LINES)}\n`;
    await writeText(join(root, path), text);
    return { label: `write ${path}`, paths: [path], check: "reconcile" };
  }
  const path = random.pick(RECORD_FILES);
  const absolute = join(root, path);
  const current = await readOptional(absolute);
  if (roll === 3) {
    await writeOrRemove(absolute, undefined);
    return { label: `delete ${path}`, paths: [path], check: "either" };
  }
  if (roll === 4) {
    await writeOrRemove(absolute, baseline.get(path));
    return { label: `restore ${path}`, paths: [path], check: "either" };
  }
  if (roll === 5 && EPIC_FILES.includes(path) && current !== undefined) {
    const pin = random.pick(PIN_LINES);
    const lines = current.split("\n");
    const index = lines.findIndex((line) => /^skill\s/.test(line));
    if (index >= 0) lines[index] = pin;
    else lines.splice(1, 0, pin);
    await writeText(absolute, lines.join("\n"));
    return { label: `pin ${pin}`, paths: [path], check: "either" };
  }
  if (current === undefined) {
    const text = `spec Extra\nstatus proposed\nbasis inferred\nlocation tests\n${tokenOf()}\n`;
    const body = path.endsWith(".spec")
      ? text
      : `plan Extra\n    title Extra\n    goal\n        ${tokenOf()}\n`;
    await writeText(absolute, body);
    return { label: `create ${path}`, paths: [path], check: "either" };
  }
  const edited = mutateLines(random, current, tokenOf);
  await writeText(absolute, edited.text);
  return {
    label: `${edited.label} in ${path}`,
    paths: [path],
    check: "either",
  };
}

async function assertParity(
  root: string,
  workspace: WorkflowWorkspace,
  history: readonly string[],
  where: string,
): Promise<void> {
  const incremental = workspace.snapshot.result;
  const full = (await checkRepositoryWithDiscovery(root)).result;
  const difference = diagnosticDifference(
    incremental.diagnostics,
    full.diagnostics,
  );
  if (incremental.ok === full.ok && difference === undefined) return;
  throw new Error(
    `Incremental result diverged from a full check at ${where}.\n` +
      `Trace (last 12):\n${history
        .slice(-12)
        .map((line) => `  ${line}`)
        .join("\n")}\n` +
      `ok: incremental ${incremental.ok}, full ${full.ok}\n` +
      (difference ?? ""),
  );
}

/** A short description of how two diagnostic lists differ; undefined when they are equal. */
export function diagnosticDifference(
  incremental: readonly RepositoryDiagnostic[],
  full: readonly RepositoryDiagnostic[],
): string | undefined {
  const actual = canonicalDiagnostics(incremental);
  const expected = canonicalDiagnostics(full);
  if (JSON.stringify(actual) === JSON.stringify(expected)) return undefined;
  const remaining = [...actual];
  const onlyFull: string[] = [];
  for (const entry of expected) {
    const index = remaining.indexOf(entry);
    if (index < 0) onlyFull.push(entry);
    else remaining.splice(index, 1);
  }
  const show = (label: string, entries: readonly string[]) =>
    entries.length === 0
      ? ""
      : `${label} (${entries.length}):\n${entries
          .slice(0, 8)
          .map((entry) => `  ${entry}`)
          .join("\n")}\n`;
  return (
    show("missing from incremental", onlyFull) +
    show("extra in incremental", remaining)
  );
}

async function assertOverlayParity(
  root: string,
  workspace: WorkflowWorkspace,
  path: string,
  random: ParityRandom,
  history: readonly string[],
): Promise<void> {
  const absolute = join(root, path);
  const disk = await readFile(absolute, "utf8");
  const buffer = `${disk}\n${random.pick(REFERENCE_TOKENS)}\n`;
  const overlaid = await workspace.checkWithOverlays(new Map([[path, buffer]]));
  await writeText(absolute, buffer);
  let full;
  try {
    full = (await checkRepositoryWithDiscovery(root)).result;
  } finally {
    await writeText(absolute, disk);
  }
  const difference = diagnosticDifference(
    overlaid.result.diagnostics,
    full.diagnostics,
  );
  if (overlaid.result.ok === full.ok && difference === undefined) return;
  throw new Error(
    `Overlay check diverged from a full check of the same buffer for ${path}.\n` +
      `Trace (last 12):\n${history
        .slice(-12)
        .map((line) => `  ${line}`)
        .join("\n")}\n` +
      `ok: overlay ${overlaid.result.ok}, full ${full.ok}\n` +
      (difference ?? ""),
  );
}
