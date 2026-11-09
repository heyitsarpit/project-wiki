import { isDeepStrictEqual } from "node:util";

import type { FileChange } from "./file-transaction.js";
import { checkProposedRepositoryWithSourceSnapshot } from "./checked-repository.js";
import type { RepositoryDiagnostic } from "./repository-discovery.js";
import { overlayRepositorySourceSnapshot } from "./repository-discovery.js";
import {
  executeRepositoryMutation,
  type RepositoryMutationContext,
} from "./repository-mutation.js";
import { analyzeWorkflowDocumentArtifact } from "./workflow-codec-analysis.js";
import { proposeTaskEdit } from "./workflow-edit-proposals.js";
import { proseDecisions, type ProseDecision } from "./workflow-links.js";

/** A write the run makes refused for an expected reason. */
export interface RunWriteRefusal {
  readonly ok: false;
  readonly message: string;
  readonly diagnostics: readonly RepositoryDiagnostic[];
}

class Refusal extends Error {
  constructor(
    message: string,
    readonly diagnostics: readonly RepositoryDiagnostic[] = [],
  ) {
    super(message);
  }
}

async function refusing<T>(
  run: () => Promise<T>,
): Promise<T | RunWriteRefusal> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Refusal)
      return {
        ok: false,
        message: error.message,
        diagnostics: error.diagnostics,
      };
    throw error;
  }
}

async function checkProposed(
  context: RepositoryMutationContext,
  changes: readonly FileChange[],
) {
  let proposed = context.sourceSnapshot;
  for (const change of changes)
    if (change.content !== null)
      proposed = await overlayRepositorySourceSnapshot(
        context.root,
        proposed,
        change.path,
        change.content,
      );
  return checkProposedRepositoryWithSourceSnapshot(
    context.root,
    proposed,
    context.checkedSnapshot,
  );
}

async function assertChecks(
  context: RepositoryMutationContext,
  changes: readonly FileChange[],
): Promise<void> {
  const checked = await checkProposed(context, changes);
  if (!checked.result.ok)
    throw new Refusal("The write was refused.", checked.result.diagnostics);
}

function decisionKey(decision: ProseDecision): string {
  return `${decision.filePath}:${decision.line}:${decision.judge}:${decision.date}:${decision.text}`;
}

/**
 * Re-read the decisions of the proposed files: the target must now read
 * `done` and every other decision must be unchanged.
 */
async function assertOnlyMarkedRead(
  context: RepositoryMutationContext,
  changes: readonly FileChange[],
  target: ProseDecision,
): Promise<void> {
  const checked = await checkProposed(context, changes);
  const comparable = (decision: ProseDecision) => {
    const { paragraph: _paragraph, ...rest } = decision;
    return decisionKey(decision) === decisionKey(target)
      ? { ...rest, read: "done" as const }
      : rest;
  };
  const expected = proseDecisions(context.checkedSnapshot.discovery).map(
    comparable,
  );
  const actual = proseDecisions(checked.discovery).map(comparable);
  if (!isDeepStrictEqual(actual, expected))
    throw new Refusal(
      `Marking the decision at ${placed(target)} read would change more than its User's read line.`,
    );
}

/** Which decision `workflow read` marks: the line its lead is on, or the Epic note that holds it. */
export type DecisionTarget =
  | {
      readonly kind: "line";
      readonly filePath: string;
      readonly line: number;
    }
  | { readonly kind: "note"; readonly timestamp: string };

/** A decision marked read. */
export interface DecisionRead {
  readonly ok: true;
  readonly filePath: string;
  readonly line: number;
  readonly text: string;
}

function placed(decision: ProseDecision): string {
  return `${decision.filePath}:${decision.line}`;
}

function findDecision(
  context: RepositoryMutationContext,
  target: DecisionTarget,
): ProseDecision {
  const { discovery } = context.checkedSnapshot;
  const decisions = proseDecisions(discovery);
  if (target.kind === "line") {
    const decision = decisions.find(
      ({ filePath, line }) =>
        filePath === target.filePath && line === target.line,
    );
    if (!decision)
      throw new Refusal(
        `No decision starts at ${target.filePath}:${target.line}; workflow status lists the pending ones with their lines.`,
      );
    return decision;
  }
  const holders = discovery.epics.flatMap(({ path, model }) => {
    const notes = model.notes ?? [];
    return notes.flatMap((note, index) =>
      Date.parse(note.timestamp) === Date.parse(target.timestamp)
        ? [{ path, from: note.line, to: notes[index + 1]?.line ?? Infinity }]
        : [],
    );
  });
  if (holders.length === 0)
    throw new Refusal(`No Epic note is stamped ${target.timestamp}.`);
  const pending = decisions.filter(
    ({ filePath, line, read }) =>
      read === "pending" &&
      holders.some(
        ({ path, from, to }) => path === filePath && line > from && line < to,
      ),
  );
  if (pending.length === 0)
    throw new Refusal(
      `The note stamped ${target.timestamp} holds no decision pending the user's read.`,
    );
  if (pending.length > 1)
    throw new Refusal(
      `The note stamped ${target.timestamp} holds ${pending.length} pending decisions; name one by its line: ${pending.map(placed).join(", ")}.`,
    );
  return pending[0]!;
}

/**
 * Mark one decision read: its `User's read: pending` becomes `done`, in place.
 *
 * When to use: after the user has read a decision `workflow status` lists.
 *
 * Details: the one in-place edit a note permits. The decision is found as
 * `workflow status` finds it, by the line of its `Decision (...)` lead or by
 * the timestamp of the Epic note that holds it; nothing else in the file
 * changes.
 *
 * Gotchas: refused when the target is not a decision, is already read, or
 * has no `User's read:` line; a note holding several pending decisions must
 * be named by line.
 */
export function markDecisionRead(
  root: string,
  target: DecisionTarget,
): Promise<DecisionRead | RunWriteRefusal> {
  return refusing(() =>
    executeRepositoryMutation<DecisionRead>(root, async (context) => {
      const decision = findDecision(context, target);
      if (decision.read === "done")
        throw new Refusal(
          `The decision at ${placed(decision)} is already read.`,
        );
      if (decision.read === undefined || decision.readLine === undefined)
        throw new Refusal(
          `The decision at ${placed(decision)} has no "User's read: pending" line.`,
        );
      const source = context.sourceSnapshot.contents.get(decision.filePath);
      if (source === undefined)
        throw new Refusal(`${decision.filePath} is not in the checked source.`);
      const lines = source.split("\n");
      const index = decision.readLine - 1;
      lines[index] = lines[index]!.replace(
        /(User's read:\s*)pending\b/,
        "$1done",
      );
      const changes = [
        {
          path: decision.filePath,
          expected: source,
          content: lines.join("\n"),
        },
      ];
      return {
        changes,
        validate: (validation, proposed) =>
          assertOnlyMarkedRead(validation, proposed, decision),
        postcondition: async () => ({
          ok: true as const,
          filePath: decision.filePath,
          line: decision.line,
          text: decision.text,
        }),
      };
    }),
  );
}

/** A phase's draft Tasks opened. */
export interface PhaseOpened {
  readonly ok: true;
  readonly filePath: string;
  readonly opened: readonly string[];
}

/**
 * Open every `draft` Task of one phase.
 *
 * When to use: when the user approves a phase's work, to move its Tasks from
 * `draft` to `open` in one write.
 *
 * Details: one file change, checked as `workflow check` would; Tasks in any
 * other status are left alone. A phase with no draft Task writes nothing.
 *
 * Gotchas: refused unless the repository checks clean and the Epic is
 * `active`, because a draft Epic's work waits for the user's approval.
 */
export function openPhaseDrafts(
  root: string,
  epicId: string,
  phaseId: string,
): Promise<PhaseOpened | RunWriteRefusal> {
  return refusing(() =>
    executeRepositoryMutation<PhaseOpened>(root, async (context) => {
      const { discovery, result } = context.checkedSnapshot;
      if (!result.ok)
        throw new Refusal(
          "The repository does not check clean.",
          result.diagnostics,
        );
      const epic = discovery.epics.find(({ model }) => model.id === epicId);
      if (!epic) throw new Refusal(`Epic ${epicId} does not exist.`);
      if (epic.model.status !== "active")
        throw new Refusal(
          `Epic ${epicId} is ${epic.model.status}; its Tasks open once it is active (the user's approval).`,
        );
      const phase = discovery.phases.find(
        ({ model }) => model.epicId === epicId && model.id === phaseId,
      );
      if (!phase)
        throw new Refusal(`Phase ${epicId}.${phaseId} does not exist.`);
      const drafts = phase.model.tasks
        .filter(({ status }) => status === "draft")
        .map(({ id }) => id);
      const expected = context.sourceSnapshot.contents.get(phase.path);
      if (expected === undefined)
        throw new Refusal(`${phase.path} is not in the checked source.`);
      let content = expected;
      for (const id of drafts) {
        const proposal = proposeTaskEdit(
          analyzeWorkflowDocumentArtifact(phase.path, content),
          id,
          { status: "open" },
        );
        if (!proposal.ok)
          throw new Refusal("The write was refused.", proposal.diagnostics);
        content = proposal.content;
      }
      const changes =
        content === expected ? [] : [{ path: phase.path, expected, content }];
      return {
        changes,
        validate: (validation, proposed) => assertChecks(validation, proposed),
        postcondition: async () => ({
          ok: true as const,
          filePath: phase.path,
          opened: drafts,
        }),
      };
    }),
  );
}
