// ──────────────────────────────────────────────
// cellEdit.ts: a value as the text it is edited as in its cell, and back. The text never changes the type: 5 typed over an
// int64 is an int64. A field that is missing or null takes the type its column has.
// ──────────────────────────────────────────────

import { readValueText } from './mongoFilterText';
import {
  ENCRYPTED_BINARY_SUBTYPE,
  mongoString,
  type MongoValue,
  type MongoValueKind
} from './mongoValue';
import { prettyShellText } from './mongoShellText';
import { draftAs, draftOf, isValueless, readDraft, type ValueDraftResult } from './valueDraft';
import { kindLabel, typeLabel } from './valueText';

export interface CellDraft {
  readonly text: string;
  /** Undefined where nothing says what a new value has to be: the text itself then does. */
  readonly kind?: MongoValueKind;
  readonly typeName: string;
  readonly isShellText: boolean;
  readonly choices?: readonly string[];
  readonly isReadOnly?: boolean;
}

const BOOLS = ['true', 'false'];

/** `columnKind` is the type of the other values in the column. */
export function cellDraft(value: MongoValue | undefined, columnKind?: MongoValueKind): CellDraft {
  if (!value || value.kind === 'null') {
    return {
      text: '',
      kind: columnKind,
      typeName: columnKind ? kindLabel(columnKind) : 'any type',
      isShellText: columnKind !== undefined && draftAs(EMPTY, columnKind, 0).syntax === 'shell',
      choices: columnKind === 'bool' ? BOOLS : undefined
    };
  }
  const { kind } = value;
  const isReadOnly =
    isValueless(kind) || (value.kind === 'binary' && value.subtype === ENCRYPTED_BINARY_SUBTYPE);
  const { text, syntax } = draftOf(value);
  return {
    text: isValueless(kind) ? kindLabel(kind) : text,
    kind,
    typeName: typeLabel(value),
    isShellText: syntax === 'shell',
    choices: kind === 'bool' ? BOOLS : undefined,
    isReadOnly
  };
}

const EMPTY = draftOf(mongoString(''));

/** What was typed into the cell of `value`. */
export function readCell(
  value: MongoValue | undefined,
  columnKind: MongoValueKind | undefined,
  text: string
): ValueDraftResult {
  const { kind, isShellText } = cellDraft(value, columnKind);
  if (kind === undefined) {
    const read = readValueText(text);
    return { ok: true, value: read.ok ? read.value : mongoString(text) };
  }
  // A string with a carriage return is edited in quotes; one that is not there yet never needs them.
  return readDraft({ kind, syntax: isShellText ? 'shell' : 'plain', text });
}

/** The text of an object, array or other shell value laid out over lines. Throws when it cannot be read. */
export function formatCellText(text: string): string {
  const read = readValueText(text);
  if (!read.ok) throw new Error(read.error.message);
  return prettyShellText(read.value);
}
