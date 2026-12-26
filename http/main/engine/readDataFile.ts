import { baseNameOf } from '@ext/http/shared/fileGrants';
import { MAX_DATA_BYTES, parseDataFile, type ParsedRows } from '@ext/http/shared/run/dataFile';
import { readWholeFile } from '../wholeFile';

/** Reads the data file of a run here, where a large one holds up nothing but requests. */
export async function readDataFile(path: string): Promise<ParsedRows> {
  const bytes = await readWholeFile(path, MAX_DATA_BYTES, '10 MB limit of a data file');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Read anyway, it would send broken text.
    return {
      ok: false,
      message: 'The file is not UTF-8 text. Save it as UTF-8 and pick it again.'
    };
  }
  return parseDataFile(baseNameOf(path), text);
}
