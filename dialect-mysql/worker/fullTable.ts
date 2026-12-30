/**
 * The table of "The table 'x' is full" (ER_RECORD_FILE_FULL), or null for any other error. The server says it of a table in
 * memory that reached its own limit, and of any other table when its storage has no room left.
 */
export function fullTableOf(err: unknown): string | null {
  const { code, message } = (err ?? {}) as { code?: string; message?: string };
  if (code !== 'ER_RECORD_FILE_FULL') return null;
  return /'([^']+)'/.exec(message ?? '')?.[1] ?? null;
}

/** Whether a full table of this engine means that no other table can be written either. */
export function isServerFull(engine: string | undefined): boolean {
  return engine !== undefined && engine.toUpperCase() !== 'MEMORY';
}
