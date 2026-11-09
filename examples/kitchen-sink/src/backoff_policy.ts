export const BASE_DELAY_MS = 200;
export const MAX_DELAY_MS = 30_000;

export function nextDelay(attempt: number): number {
  return Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1));
}
