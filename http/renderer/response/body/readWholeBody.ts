import { formatBytesKB } from '@host/renderer/platform';
import { httpApi } from '@ext/http/renderer/http.api';

const PART_BYTES = 1024 * 1024;
/** More than that belongs in a file. */
const MAX_COPIED_CHARS = 10 * 1024 * 1024;

/** The whole text of a body or view, secrets masked, for the clipboard. */
export async function readWholeBody(bodyId: string): Promise<string> {
  let text = '';
  let start = 0;
  for (;;) {
    const part = await httpApi.readBody(bodyId, start, PART_BYTES);
    if (part.end === start) return text;
    text += part.text;
    start = part.end;
    if (text.length > MAX_COPIED_CHARS) {
      throw new Error(
        `This body is longer than ${formatBytesKB(MAX_COPIED_CHARS)}. Save it to a file instead.`
      );
    }
  }
}
