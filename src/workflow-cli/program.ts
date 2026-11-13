/**
 * The installed command name. Printed usage, help and error text derive from it through `cmd()`
 * and `usage()`. package.json `bin` must use the same key (a test asserts it).
 */
export const CLI_NAME = "wk";

/** Human-facing title in the help banner. */
export const CLI_TITLE = "wk CLI — Plans, Tasks, Specs";

/** Render a command line for help, usage and error text: `cmd("index")` -> `<name> index`. */
export function cmd(rest: string): string {
  return `${CLI_NAME} ${rest}`;
}

/** Render a one-line usage string: `usage("check [path]")` -> `Usage: <name> check [path]`. */
export function usage(rest: string): string {
  return `Usage: ${cmd(rest)}`;
}
