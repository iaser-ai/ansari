// Pure helpers for the admin analytics charts (issue #361). Kept in a plain
// .ts module, not inside charts.tsx, so the node test environment can import
// them without a DOM or a TSX transform.

/** One colour per channel, cycled when there are more channels than colours. */
export const SOURCE_COLOURS = ['#0070f3', '#94a3b8', '#0f9d58', '#d93025', '#f9ab00', '#7b1fa2'];

/** Every source key across the window, sorted, so a channel keeps its colour. */
export function sourceKeys(rows: { sources: Record<string, number> }[]): string[] {
  const keys = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row.sources)) keys.add(key);
  }
  return [...keys].sort();
}

/**
 * The value a chart series reads for one source on one row. A dotted path
 * string (`sources.<name>`) is read by recharts as a path into the object, so
 * a source containing a dot renders nothing; a lookup function is not (Amr,
 * PR #524).
 */
export function sourceValue(
  row: { sources: Record<string, number> },
  source: string,
): number {
  return row.sources[source] ?? 0;
}