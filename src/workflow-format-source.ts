import { extname } from "node:path";

import { formatSpec } from "./formatter.js";
import { RECORDS_DIR } from "./records-dir.js";
import {
  formatEpicLog,
  formatEpicTask,
  formatPhaseTasks,
  formatPlan,
  workflowTaskFileKind,
} from "./workflow-artifacts.js";

/** The line length records wrap to. */
export const recordLineLimit = 120;

/**
 * The source of one record file in its formatted form.
 *
 * Details: `.spec`, `.plan` and `.task` files under the records folder; any
 * other path, and any source the formatter refuses, comes back unchanged.
 */
export function formatRecordSource(source: string, path: string): string {
  try {
    const extension = extname(path).toLowerCase();
    const crlf = source.includes("\r\n");
    let formatted: string | undefined;
    if (extension === ".spec") formatted = formatSpec(source);
    else if (extension === ".plan" && path.startsWith(`${RECORDS_DIR}/plans/`))
      formatted = formatPlan(source, path);
    else if (extension === ".task" && path.startsWith(`${RECORDS_DIR}/tasks/`))
      formatted =
        workflowTaskFileKind(path) === "epic"
          ? formatEpicTask(source, path)
          : workflowTaskFileKind(path) === "epic-log"
            ? formatEpicLog(source, path)
            : formatPhaseTasks(source, path);
    if (formatted === undefined) return source;
    return crlf ? formatted.replace(/\n/g, "\r\n") : formatted;
  } catch {
    return source;
  }
}

/**
 * An edit's new file content, wrapped when the edit left a line over the limit.
 *
 * Details: a file with no long line is returned as written, so an edit never
 * reformats lines it did not touch.
 */
export function wrapLongLines(source: string, path: string): string {
  return source.split("\n").some((line) => line.length > recordLineLimit)
    ? formatRecordSource(source, path)
    : source;
}
