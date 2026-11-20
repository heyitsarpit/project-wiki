import { execFile } from "node:child_process";

/**
 * The one place the CLI runs git.
 *
 * When to use: every git question (commit history, file contents at a revision, trailers) goes
 * through {@link runGit}, so there is one timeout, one environment and no shell.
 *
 * Details: arguments are an array handed to `execFile`; nothing is interpolated into a command line.
 * Standard input is always closed, so git never waits on it. A failure, a timeout or a missing git
 * is a value, never a throw.
 */

/** What one git run gave back. */
export type GitResult =
  | { readonly ok: true; readonly stdout: string }
  | { readonly ok: false; readonly message: string };

/** How long one git run may take. */
export const gitTimeoutMs = 20_000;

const inheritedGitVariables = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
];

function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_OPTIONAL_LOCKS: "0",
    LC_ALL: "C",
  };
  for (const name of inheritedGitVariables) delete env[name];
  return env;
}

/** Run `git ARGS` in `cwd`, optionally with text on standard input. */
export function runGit(
  cwd: string,
  args: readonly string[],
  input = "",
): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = execFile(
      "git",
      [...args],
      {
        cwd,
        encoding: "utf8",
        env: gitEnvironment(),
        maxBuffer: 256 * 1024 * 1024,
        timeout: gitTimeoutMs,
        windowsHide: true,
      },
      (error, stdout, stderr) =>
        resolve(
          error
            ? { ok: false, message: stderr.trim() || error.message }
            : { ok: true, stdout },
        ),
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

/** What a byte-exact git run gave back. */
export type GitBytesResult =
  | { readonly ok: true; readonly stdout: Buffer }
  | { readonly ok: false; readonly message: string };

/** Like {@link runGit}, but standard output is kept as bytes (for `cat-file --batch`). */
export function runGitBytes(
  cwd: string,
  args: readonly string[],
  input = "",
): Promise<GitBytesResult> {
  return new Promise((resolve) => {
    const child = execFile(
      "git",
      [...args],
      {
        cwd,
        encoding: "buffer",
        env: gitEnvironment(),
        maxBuffer: 256 * 1024 * 1024,
        timeout: gitTimeoutMs,
        windowsHide: true,
      },
      (error, stdout, stderr) =>
        resolve(
          error
            ? { ok: false, message: String(stderr).trim() || error.message }
            : { ok: true, stdout },
        ),
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}
