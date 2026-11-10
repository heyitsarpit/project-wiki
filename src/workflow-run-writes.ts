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
