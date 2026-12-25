import { isRecord } from '@shared/utils/guards';
import type { ImportedScript } from './importResult';

/**
 * The scripts an import kept with a request, a folder or a collection. They are written for another program: they are
 * shown and exported again, and never run. The document's reader does not look at them, so this does.
 */
export function importedScriptsOf(source: unknown): ImportedScript[] {
  if (!isRecord(source) || !Array.isArray(source.importedScripts)) return [];
  return source.importedScripts.flatMap((entry: unknown) =>
    isRecord(entry) && typeof entry.listen === 'string' && typeof entry.text === 'string'
      ? [{ listen: entry.listen, text: entry.text }]
      : []
  );
}
