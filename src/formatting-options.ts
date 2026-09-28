export type IndentationWidth = 2 | 4;

export interface FormattingOptions {
  readonly indentationWidth?: IndentationWidth;
}

export const defaultIndentationWidth: IndentationWidth = 4;

export function resolveIndentationWidth(
  options?: FormattingOptions,
): IndentationWidth {
  return options?.indentationWidth ?? defaultIndentationWidth;
}
