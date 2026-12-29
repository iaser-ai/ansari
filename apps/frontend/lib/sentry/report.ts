/**
 * Where a caught error is reported (#468). Each platform registers its
 * reporter when it starts, so a component needs no platform file; until then,
 * or with reporting off, a report does nothing.
 */
type Reporter = (error: unknown) => void;

let reporter: Reporter | null = null;

export function setReporter(next: Reporter | null): void {
  reporter = next;
}

/** Reports an error the app caught. The reporter does not throw. */
export function reportCaught(error: unknown): void {
  reporter?.(error);
}
