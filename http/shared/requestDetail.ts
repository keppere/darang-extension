import type { HttpBody, HttpField, HttpRequestItem } from './collection.types';
import { captureText, checkSubject } from './checks/checkTexts';
import { historyTemplate, historyValues } from './historyTemplate';
import { isBlankScript, SCRIPT_PHASE_LABELS } from './scripts/scriptTexts';
import { maskKnownTokens } from './transfer/credentialNames';

/** More of a body is for the request's own tab. */
export const MAX_DETAIL_CHARS = 20_000;
/** What is read past that, so that a credential the cut goes through is known for one. */
const CHARS_PAST_CUT = 1000;

export interface DetailRow {
  id: string;
  name: string;
  value?: string;
  isOff: boolean;
  /** A credential was typed here that is not saved. The value itself is never in a row. */
  isHeld?: true;
}

/** One part of a request, to read. */
export interface DetailPart {
  label: string;
  rows?: DetailRow[];
  text?: string;
  /** What is not shown, and why. */
  note?: string;
}

const LEFT_OUT = 'Not shown here: it is too long, or holds a password or key as plain text.';

const isOff = ({ enabled }: { enabled?: boolean }): boolean => enabled === false;

const fieldRows = (fields: readonly HttpField[]): DetailRow[] =>
  fields.map(field => ({
    id: field.id,
    name: field.name,
    value: maskKnownTokens(field.value),
    isOff: isOff(field)
  }));

const fileName = (path: string): string => path.split(/[\\/]/).at(-1) || 'No file chosen';

function bodyPart(body: HttpBody): DetailPart {
  const label = 'Body';
  const isCut = 'text' in body && body.text.length > MAX_DETAIL_CHARS;
  const start = isCut
    ? {
        ...body,
        // A token is found by how it begins, and only whole. One longer than what is read is masked first.
        text: maskKnownTokens(body.text).slice(0, MAX_DETAIL_CHARS + CHARS_PAST_CUT)
      }
    : body;
  const shown = historyTemplate({ method: '', url: '', params: [], headers: [], body: start })
    .template.body;
  if (!shown) return { label, note: LEFT_OUT };
  switch (shown.kind) {
    case 'json':
    case 'text':
      return {
        label,
        text: maskKnownTokens(shown.text).slice(0, isCut ? MAX_DETAIL_CHARS : undefined),
        ...(isCut
          ? { note: 'Only its beginning is shown here. Open the request for all of it.' }
          : {})
      };
    case 'form':
      return { label, rows: fieldRows(shown.fields) };
    case 'multipart':
      return {
        label,
        rows: shown.parts.map(part =>
          part.kind === 'unsupported'
            ? { id: part.id, name: 'Part of a later version', isOff: false }
            : {
                id: part.id,
                name: part.name,
                value:
                  part.kind === 'text'
                    ? maskKnownTokens(part.value)
                    : `File ${fileName(part.path)}`,
                isOff: isOff(part)
              }
        )
      };
    case 'file':
      return { label, text: `File ${fileName(shown.path)}` };
    case 'unsupported':
      return { label, note: 'It was saved by a later version of Darang.' };
    default:
      return shown satisfies never;
  }
}

/**
 * What a request holds, part by part, without the credentials typed into it. A part with nothing in it is left out.
 * `heldIds` are its headers and values with a credential that is not in the collection.
 */
export function requestDetail(
  item: HttpRequestItem,
  heldIds: ReadonlySet<string> = new Set()
): DetailPart[] {
  const credentialRows = (fields: readonly HttpField[]): DetailRow[] =>
    fieldRows(fields).map(row => (heldIds.has(row.id) ? { ...row, isHeld: true } : row));
  const { request, checks = [], captures = [], scripts = {}, examples = [], environment } = item;
  const { template } = historyTemplate({ ...request, body: undefined });
  const isSocket = request.socket !== undefined;
  const parts: DetailPart[] = [
    { label: 'Values', rows: credentialRows(historyValues(environment?.values ?? [])) },
    {
      label: 'Messages',
      rows: (request.socket?.messages ?? []).map(({ id, name }) => ({ id, name, isOff: false }))
    },
    { label: 'Params', rows: fieldRows(template.params) },
    { label: 'Headers', rows: credentialRows(template.headers) },
    ...(request.body && !isSocket ? [bodyPart(request.body)] : []),
    {
      label: 'Checks',
      rows: (isSocket ? [] : checks).map(check =>
        check.kind === 'unsupported'
          ? { id: check.id, name: 'Check of a later version', isOff: false }
          : { id: check.id, name: checkSubject(check), isOff: isOff(check) }
      )
    },
    {
      label: 'Capture',
      rows: (isSocket ? [] : captures).map(capture =>
        capture.kind === 'unsupported'
          ? { id: capture.id, name: 'Capture of a later version', isOff: false }
          : { id: capture.id, name: captureText(capture), isOff: isOff(capture) }
      )
    },
    {
      label: 'Scripts',
      rows: (['before', 'after'] as const).flatMap(phase =>
        !isBlankScript(scripts[phase]?.text) && !(isSocket && phase === 'after')
          ? [{ id: phase, name: SCRIPT_PHASE_LABELS[phase], isOff: false }]
          : []
      )
    },
    {
      label: 'Examples',
      rows: (isSocket ? [] : examples).map(({ id, name }) => ({ id, name, isOff: false }))
    }
  ];
  return parts.filter(({ rows }) => rows === undefined || rows.length > 0);
}
