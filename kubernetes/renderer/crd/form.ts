import { parseDocument, type Document } from 'yaml';

export type FieldPath = readonly string[];
export type FieldType = 'text' | 'number' | 'boolean' | 'select' | 'list';

/** The text parsed as a document, or nothing when it is not YAML. */
function open(text: string): Document | undefined {
  const doc = parseDocument(text);
  return doc.errors.length > 0 ? undefined : doc;
}

/** The value at a path of the YAML, as plain data (undefined when it is not there). */
export function readField(text: string, path: FieldPath): unknown {
  const doc = open(text);
  if (!doc) return undefined;
  const node = doc.getIn([...path], false);
  return node && typeof node === 'object' && 'toJSON' in node
    ? (node as { toJSON(): unknown }).toJSON()
    : node;
}

/** What a form control shows for a value. */
export function toControl(value: unknown, type: FieldType): string | boolean {
  if (type === 'boolean') return value === true;
  if (type === 'list') return Array.isArray(value) ? value.map(String).join(', ') : '';
  return value === undefined || value === null ? '' : String(value);
}

/** The value a control's text means for the field; `undefined` removes the field. */
export function fromControl(raw: string | boolean, type: FieldType): unknown {
  if (type === 'boolean') return raw === true;
  const text = String(raw);
  if (type === 'list') {
    const items = text
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    return items.length > 0 ? items : undefined;
  }
  if (text.trim() === '') return undefined;
  if (type === 'number') {
    const n = Number(text);
    return Number.isFinite(n) ? n : undefined;
  }
  return text;
}

/**
 * The YAML with one field set (or removed, for `undefined`), the rest of the text left as it was: comments, order
 * and quoting survive, because the document is edited and not rebuilt. Parents that do not exist are made. Text
 * that is not YAML is returned unchanged.
 */
export function writeField(text: string, path: FieldPath, value: unknown): string {
  const doc = open(text);
  if (!doc) return text;
  // An unset flag turned off stays unset: its absence already says false, and nothing is added for it.
  if (value === false && doc.getIn([...path]) === undefined) return text;
  if (value === undefined) {
    doc.deleteIn([...path]);
    // An object left empty by the removal goes too, so the manifest does not collect `spec: {}` husks.
    for (let depth = path.length - 1; depth > 1; depth--) {
      const parent = doc.getIn(path.slice(0, depth), true);
      if (
        parent &&
        typeof parent === 'object' &&
        'items' in parent &&
        (parent as { items: unknown[] }).items.length === 0
      ) {
        doc.deleteIn(path.slice(0, depth));
      } else break;
    }
  } else {
    doc.setIn([...path], value);
  }
  return doc.toString({ lineWidth: 0 });
}
