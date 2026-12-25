import { errorMessage } from '@shared/utils/errors';
import { JsonPathError, JsonQuery, type JsonValue } from '../jsonPath';

/** The JSON of a reply's body, or why there is none to look at. */
export type ReplyJson = { ok: true; json: JsonQuery } | { ok: false; problem: string };

/** Values that were looked up, or why none were. */
export type Found = { ok: true; values: JsonValue[] } | { ok: false; problem: string };

export function readReplyJson(text: string): ReplyJson {
  try {
    return { ok: true, json: new JsonQuery(text) };
  } catch (err) {
    if (err instanceof JsonPathError) return { ok: false, problem: 'The body is not JSON.' };
    throw err;
  }
}

/** Why a path could not be followed, or the error itself when it is not about the path. */
export function pathProblem(err: unknown): string {
  if (!(err instanceof JsonPathError)) throw err;
  // It words them for the filter of the body.
  return errorMessage(err).replace(/^(The|This|A quote in the) filter/, '$1 path');
}

export function findIn(reply: ReplyJson, path: string): Found {
  if (!reply.ok) return reply;
  if (path.trim() === '') return { ok: false, problem: 'No path was entered.' };
  try {
    return { ok: true, values: reply.json.find(path) };
  } catch (err) {
    return { ok: false, problem: pathProblem(err) };
  }
}

/** The one value a path leads to. */
export function findOne(
  reply: ReplyJson,
  path: string
): { ok: true; value: JsonValue } | { ok: false; problem: string } {
  const found = findIn(reply, path);
  if (!found.ok) return found;
  const [value, ...others] = found.values;
  if (!value) return { ok: false, problem: 'The path finds nothing.' };
  if (others.length > 0) {
    return {
      ok: false,
      problem: `The path finds ${others.length + 1} values. It must lead to one.`
    };
  }
  return { ok: true, value };
}
