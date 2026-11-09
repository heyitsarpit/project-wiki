import { Result } from "effect";

const listItemPattern = /^[^\s,[\]]+$/;

/**
 * Parse one `--set` value of a list field.
 *
 * Details: a list is written as one item (`a`), comma-separated items
 * (`a,b`) or an artifact-style array (`[a, b]`); an empty value or `[]` is the
 * empty list. Items may not contain spaces, commas or brackets.
 */
export function parseListValue(
  field: string,
  raw: string,
): Result.Result<readonly string[], string> {
  const trimmed = raw.trim();
  const bracketed = /^\[(.*)\]$/.exec(trimmed);
  const body = bracketed ? bracketed[1]! : trimmed;
  if (body.trim() === "") return Result.succeed([]);
  const items = body.split(",").map((item) => item.trim());
  return items.every((item) => listItemPattern.test(item))
    ? Result.succeed(items)
    : Result.fail(listError(field, raw));
}

function listError(field: string, raw: string): string {
  return `--set ${field}=${raw}: ${field} is a list; write --set ${field}=a --set ${field}=b, ${field}=[a, b] or ${field}=a,b (items without spaces).`;
}

/**
 * Collect `FIELD=VALUE` flags; list fields may repeat and their items are
 * joined in order, other fields may be given once.
 */
export function parseFieldFlags(
  values: readonly string[],
  flag: string,
  listFields: ReadonlySet<string>,
): {
  readonly values: ReadonlyMap<string, readonly string[]>;
  readonly errors: readonly string[];
} {
  const entries = new Map<string, string[]>();
  const errors: string[] = [];
  for (const value of values) {
    const separator = value.indexOf("=");
    if (separator <= 0) {
      errors.push(`--${flag} must use field=value.`);
      continue;
    }
    const field = value.slice(0, separator);
    const raw = value.slice(separator + 1);
    const existing = entries.get(field);
    if (!listFields.has(field)) {
      if (existing)
        errors.push(`--${flag} ${field} may be provided only once.`);
      else entries.set(field, [raw]);
      continue;
    }
    const parsed = parseListValue(field, raw);
    if (Result.isFailure(parsed)) {
      errors.push(parsed.failure);
      continue;
    }
    entries.set(field, [...(existing ?? []), ...parsed.success]);
  }
  return { values: entries, errors };
}

/** Render a list field as artifact source text, `[a, b]`. */
export function listSource(items: readonly string[]): string {
  return `[${items.join(", ")}]`;
}

/**
 * Collapse parsed flags to one source text per field, rendering list fields as
 * `[a, b]`; an empty list leaves the field out.
 */
export function sourceFieldValues(
  parsed: ReadonlyMap<string, readonly string[]>,
  listFields: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const fields = new Map<string, string>();
  for (const [field, values] of parsed) {
    if (!listFields.has(field)) fields.set(field, values[0]!);
    else if (values.length > 0) fields.set(field, listSource(values));
  }
  return fields;
}

/**
 * Parse `create` flags into one source text per field: list fields join their
 * items as `[a, b]`; `--file` flags take no lists.
 */
export function parseSourceFields(
  values: readonly string[],
  flag: string,
  listFields: ReadonlySet<string>,
): {
  readonly values: ReadonlyMap<string, string>;
  readonly errors: readonly string[];
} {
  const lists = flag === "set" ? listFields : new Set<string>();
  const parsed = parseFieldFlags(values, flag, lists);
  return {
    values: sourceFieldValues(parsed.values, lists),
    errors: parsed.errors,
  };
}
