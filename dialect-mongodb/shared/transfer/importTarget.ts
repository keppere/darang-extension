/** The server's own databases, where an import could break it. */
const SERVER_DATABASES: ReadonlySet<string> = new Set(['config', 'local']);

/** Why nothing can be imported into a place that is the server's own; undefined when it is not. */
export function serverPlaceRefusal(database: string, collection = ''): string | undefined {
  if (SERVER_DATABASES.has(database)) {
    return `"${database}" belongs to the server itself, so nothing can be imported into it.`;
  }
  if (collection.startsWith('system.')) {
    return 'System collections belong to the server, so nothing can be imported into them.';
  }
  return undefined;
}
