/**
 * The build of the daemon's language rules, shared by every artifact built from this source:
 * the CLI, and the daemon the editor extension bundles.
 *
 * Gotchas: bump it whenever a change alters what a query or an edit answers (the record
 * language, its checks, the output of a command); a daemon reporting another value is ignored
 * by the CLI, which then answers in-process.
 */
export const specdBuildId = "2026-11-21.one-line-coverage-superseded-by";

/**
 * Whether a daemon runs exactly this build's rules. A daemon that reports no build (an older
 * one) never matches.
 */
export function daemonIsCurrent(reported: unknown): boolean {
  return reported === specdBuildId;
}
