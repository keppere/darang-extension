import type { SecretValue } from '../environment';
import type { HttpCaptureResult } from '../send.types';
import type { CheckedReply } from './evaluateChecks';
import type { PreparedCapture } from './prepareChecks';
import { findOne } from './replyJson';

/** As UTF-8. The pattern that finds a value of twice this length in a reply is more than the engine can compile. */
export const MAX_CAPTURED_BYTES = 4096;

const encoder = new TextEncoder();

type Taken = { ok: true; value: string } | { ok: false; problem: string };

function take(
  capture: Extract<PreparedCapture, { source: object }>['source'],
  { headers, json }: Pick<CheckedReply, 'headers' | 'json'>
): Taken {
  if (capture.kind === 'header') {
    const wanted = capture.name.trim().toLowerCase();
    if (wanted === '') return { ok: false, problem: 'No header name was entered.' };
    const [found, ...others] = headers.filter(([name]) => name.toLowerCase() === wanted);
    if (!found) return { ok: false, problem: 'The reply has no such header.' };
    if (others.length > 0) {
      return { ok: false, problem: `The reply has ${others.length + 1} such headers.` };
    }
    return { ok: true, value: found[1] };
  }
  const found = findOne(json, capture.path);
  if (!found.ok) return found;
  const { type, text } = found.value;
  // An object could not be found again in a reply that writes it another way, and so not be masked.
  if (text === undefined || type === 'null') {
    return { ok: false, problem: 'Only a text, a number or true and false can be saved.' };
  }
  return { ok: true, value: text };
}

/** Takes values out of a reply. The results may be shown; the values are as good as secrets. */
export function captureValues(
  captures: readonly PreparedCapture[],
  reply: Pick<CheckedReply, 'headers' | 'json'>
): { results: HttpCaptureResult[]; values: SecretValue[] } {
  const values = new Map<string, string>();
  const results = captures.map((capture): HttpCaptureResult => {
    const { id, variable } = capture;
    if ('problem' in capture) return { id, variable, problem: capture.problem };
    const taken = take(capture.source, reply);
    if (!taken.ok) return { id, variable, problem: taken.problem };
    if (taken.value === '') return { id, variable, problem: 'The value is empty.' };
    if (encoder.encode(taken.value).length > MAX_CAPTURED_BYTES) {
      return { id, variable, problem: 'The value is larger than 4 KB.' };
    }
    values.set(variable, taken.value);
    return { id, variable };
  });
  return { results, values: [...values].map(([name, value]) => ({ name, value })) };
}

/** A token is longer. Hiding an id like 3 would only make every reply with a 3 in it unreadable. */
const MIN_HIDDEN_LENGTH = 4;

/** Of values that came from a reply or a script, those to hide wherever they show up. */
export const longEnoughToHide = (values: readonly SecretValue[]): SecretValue[] =>
  values.filter(({ value }) => value.length >= MIN_HIDDEN_LENGTH);
