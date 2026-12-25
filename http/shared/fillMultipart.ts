import type { HttpPart } from './collection.types';
import { baseNameOf } from './fileGrants';
import { isHeaderValue } from './headers';
import { encodeMarked, joinMarked, plainText, type MarkedText } from './markedText';
import type { BodyPiece } from './requestBody';
import { fillText, type FillProblem, type Filled, type VariableScope } from './variables';

/** As browsers write a name between the quotes of `Content-Disposition`: nothing in it can end them. */
const escapeName = (name: string): string =>
  name.replace(/\r\n|\r|\n/g, '%0D%0A').replaceAll('"', '%22');

/** The `multipart/form-data` body of a form's enabled parts. */
export function fillMultipart(
  parts: readonly HttpPart[],
  boundary: string,
  scope: VariableScope
): Filled<BodyPiece[]> {
  const problems: FillProblem[] = [];
  const pieces: BodyPiece[] = [];
  const addText = (...texts: MarkedText[]) =>
    pieces.push({ kind: 'text', content: joinMarked(texts) });
  for (const part of parts) {
    if (part.kind === 'unsupported') {
      problems.push({ kind: 'unsupported-body', fieldId: part.id });
      continue;
    }
    if (part.enabled === false) continue;
    if (part.kind === 'text' && part.name === '' && part.value === '') continue;
    const name = fillText(part.name, scope);
    const value = part.kind === 'text' ? fillText(part.value, scope) : undefined;
    const contentType =
      part.contentType?.trim() || (part.kind === 'file' ? 'application/octet-stream' : '');
    if (!isHeaderValue(contentType)) {
      problems.push({ kind: 'invalid-header-value', fieldId: part.id });
    }
    for (const filled of [name, value]) {
      if (!filled || filled.ok) continue;
      problems.push(...filled.problems.map(problem => ({ ...problem, fieldId: part.id })));
    }
    if (!name.ok || (value && !value.ok)) continue;
    const fileName =
      part.kind === 'file' ? `; filename="${escapeName(baseNameOf(part.path))}"` : '';
    const typeLine = contentType === '' ? '' : `Content-Type: ${contentType}\r\n`;
    addText(
      plainText(`--${boundary}\r\nContent-Disposition: form-data; name="`),
      encodeMarked(name.value, escapeName),
      plainText(`"${fileName}\r\n${typeLine}\r\n`),
      ...(value ? [value.value] : [])
    );
    if (part.kind === 'file') pieces.push({ kind: 'file', path: part.path });
    addText(plainText('\r\n'));
  }
  addText(plainText(`--${boundary}--\r\n`));
  return problems.length > 0 ? { ok: false, problems } : { ok: true, value: pieces };
}
