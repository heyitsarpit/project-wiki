import type {
  RepositoryDiagnostic,
  RepositoryDiscovery,
} from "./repository-discovery.js";
import type { EpicNote } from "./workflow-schema.js";
import { RECORDS_DIR } from "./records-dir.js";

/** An Epic note with the file it is written in: `epic.task` or `log.task`. */
export interface LocatedEpicNote extends EpicNote {
  readonly filePath: string;
}

/**
 * The notes of one Epic, from wherever they are written.
 *
 * When to use: every reader of an Epic's notes (`show`, `status`, `brief`),
 * so a note is read the same whether it sits in `log.task` or, in a legacy
 * Epic, in `epic.task`.
 *
 * Details: an Epic's notes live in one file. When both files hold notes,
 * `wk check` fails (`EPIC_NOTES_IN_BOTH`) and this returns the Epic
 * file's notes first, then the log's.
 */
export function epicNotes(
  discovery: Pick<RepositoryDiscovery, "epics" | "logs">,
  epicId: string,
): readonly LocatedEpicNote[] {
  const epic = discovery.epics.find(({ model }) => model.id === epicId);
  return [
    ...(epic?.model.notes ?? []).map((note) => ({
      ...note,
      filePath: epic!.path,
    })),
    ...epicLogs(discovery, epicId).flatMap((log) =>
      log.model.notes.map((note) => ({ ...note, filePath: log.path })),
    ),
  ];
}

/**
 * The files holding an Epic's log: `<EPIC>.log` and, until it is migrated,
 * `log.task`; `<EPIC>.log` first.
 */
export function epicLogs(
  discovery: Pick<RepositoryDiscovery, "logs">,
  epicId: string,
): RepositoryDiscovery["logs"] {
  return discovery.logs
    .filter(({ model }) => model.epicId === epicId)
    .sort(
      (left, right) =>
        +right.path.endsWith(".log") - +left.path.endsWith(".log"),
    );
}

/** The log a new note of the Epic is appended to: its `.log` when it exists, else its `log.task`. */
export function epicLogFile(
  discovery: Pick<RepositoryDiscovery, "logs">,
  epicId: string,
): RepositoryDiscovery["logs"][number] | undefined {
  return epicLogs(discovery, epicId)[0];
}

/**
 * Where the next note of an Epic is appended.
 *
 * Details: the log when it already holds notes or the Epic file holds none;
 * the Epic file when it holds notes and the log has none (a legacy Epic keeps
 * its notes in one place, even beside a header-only log); otherwise a new log.
 */
export function epicNoteTarget(
  discovery: Pick<RepositoryDiscovery, "epics" | "logs">,
  epicId: string,
): "epic" | "log" | "new-log" {
  const log = epicLogFile(discovery, epicId);
  const epic = discovery.epics.find(({ model }) => model.id === epicId);
  const epicHasNotes = (epic?.model.notes?.length ?? 0) > 0;
  if (log?.path.endsWith(".log")) return "log";
  if (log && (log.model.notes.length > 0 || !epicHasNotes)) return "log";
  return epicHasNotes ? "epic" : "new-log";
}

/**
 * Check how Epics and their logs fit together.
 *
 * Details: a log needs an Epic in its folder (`EPIC_LOG_WITHOUT_EPIC`), and an
 * Epic's notes live in one file (`EPIC_NOTES_IN_BOTH`, on the log's first
 * note). The log file's own grammar is checked by its codec.
 */
export function validateEpicLogs(
  discovery: Pick<RepositoryDiscovery, "epics" | "logs">,
): RepositoryDiagnostic[] {
  const diagnostics: RepositoryDiagnostic[] = [];
  for (const log of discovery.logs) {
    if (!log.path.startsWith(`${RECORDS_DIR}/tasks/`)) continue;
    const epic = discovery.epics.find(
      ({ model }) => model.id === log.model.epicId,
    );
    if (!epic) {
      diagnostics.push({
        filePath: log.path,
        line: log.model.line,
        code: "EPIC_LOG_WITHOUT_EPIC",
        message: `Log ${log.model.epicId} has no Epic: expected ${RECORDS_DIR}/tasks/${log.model.epicId}/epic.task.`,
      });
      continue;
    }
    const first = log.model.notes[0];
    if (first && epic.model.notes?.length)
      diagnostics.push({
        filePath: log.path,
        line: first.line,
        code: "EPIC_NOTES_IN_BOTH",
        message: `Epic ${log.model.epicId} has notes in both ${epic.path} and ${log.path}; move the Epic file's notes to the top of the log.`,
      });
    const current = epicLogFile(discovery, log.model.epicId);
    if (
      first &&
      current &&
      current.path !== log.path &&
      current.model.notes.length > 0
    )
      diagnostics.push({
        filePath: log.path,
        line: first.line,
        code: "EPIC_NOTES_IN_BOTH",
        message: `Epic ${log.model.epicId} has notes in both ${current.path} and ${log.path}; once ${current.path} exists, move this log's notes into it and delete ${log.path}.`,
      });
  }
  return diagnostics;
}
