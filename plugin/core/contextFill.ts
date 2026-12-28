// How full a context window is, as the percent both reporters send (#1055). Pure.

/** Tokens as a percent of the window, to one decimal and never over 100; null when either is unknown or the window is 0. */
export function pct(tokens: number | null, window: number | null): number | null {
  if (tokens === null || !window) return null;
  return Math.round(Math.min(100, (tokens / window) * 100) * 10) / 10;
}

/**
 * The window a context fills: the model's own, or the smaller one the harness compacts at (#1561). A compaction window never raises
 * the model's; either alone stands when the other is unknown.
 */
export function effectiveWindow(model: number | null, compact: number | null | undefined): number | null {
  if (!compact) return model;
  return model ? Math.min(model, compact) : compact;
}
