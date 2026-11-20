import { Option } from "effect";
import { Flag } from "effect/unstable/cli";

/**
 * The output budget of a listing: text stops at {@link DEFAULT_ROWS} rows unless `--limit N` or
 * `--all` says otherwise, and JSON stays complete unless `--limit N` is given.
 *
 * When to use: every command that prints a list of rows takes {@link budgetFlags} and renders its
 * rows with {@link cutRows}; its exit code and counts come from the whole result.
 */
export const DEFAULT_ROWS = 50;

/** The `--limit` and `--all` flags every listing takes, parsed the same way everywhere. */
export const budgetFlags = {
  limit: Flag.integer("limit").pipe(
    Flag.withDescription(
      `Print at most N rows (default ${DEFAULT_ROWS} in text; JSON is complete unless given).`,
    ),
    Flag.withMetavar("N"),
    Flag.atMost(1),
    Flag.map((values) => Option.fromNullishOr(values[0])),
  ),
  all: Flag.boolean("all").pipe(
    Flag.withDescription("Print every row in text."),
    Flag.atMost(1),
    Flag.map((values) => values.length > 0),
  ),
};

/** The parsed `--limit` and `--all` of one call. */
export interface RowBudget {
  readonly limit: Option.Option<number>;
  readonly all: boolean;
}

/** The usage problem with a budget, when it has one: a limit below 1, or `--limit` with `--all`. */
export function budgetProblem(budget: RowBudget): string | undefined {
  if (Option.isSome(budget.limit) && budget.limit.value < 1)
    return "--limit takes a count of 1 or more.";
  if (Option.isSome(budget.limit) && budget.all)
    return "--limit and --all cannot be combined.";
  return undefined;
}

/** How many rows text prints: `--limit`, else every row with `--all`, else {@link DEFAULT_ROWS}. */
export function textRows(budget: RowBudget): number {
  return Option.getOrElse(budget.limit, () =>
    budget.all ? Number.POSITIVE_INFINITY : DEFAULT_ROWS,
  );
}

/** The budget of a caller that prints every row. */
export const everyRow: RowBudget = { limit: Option.none(), all: true };

/** The rows within the budget, then the line saying how many were left out. */
export function cutRows(
  rows: readonly string[],
  budget: RowBudget,
): readonly string[] {
  const cap = textRows(budget);
  return rows.length <= cap
    ? rows
    : [
        ...rows.slice(0, cap),
        `… and ${rows.length - cap} more (--limit N or --all)`,
      ];
}

/** A JSON list cut to `--limit`, with `total` when it was cut; complete when no limit was given. */
export function cutJson<T>(
  rows: readonly T[],
  budget: RowBudget,
): { readonly rows: readonly T[]; readonly total?: number } {
  return Option.isSome(budget.limit)
    ? { rows: rows.slice(0, budget.limit.value), total: rows.length }
    : { rows };
}
