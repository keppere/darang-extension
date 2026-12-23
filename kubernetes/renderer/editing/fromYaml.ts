import { parse } from 'yaml';
import { applyDraft } from './draft';
import type { EditPath } from '../overview/types';
import { REMOVE } from './controls';
import { deepEqual, emptyDraft, setEntry, type Draft, type DraftControl } from './draft';
import { readAt } from './paths';
import { errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';

export type DraftFromYaml = { ok: true; draft: Draft } | { ok: false; message: string };

/** What an entry for `value` is: the same three shapes a table, a key/value block and a property write. */
function controlFor(value: unknown): DraftControl {
  if (Array.isArray(value)) return { type: 'list' };
  if (isRecord(value)) return { type: 'map' };
  if (typeof value === 'number')
    return Number.isInteger(value) ? { type: 'int' } : { type: 'string' };
  if (typeof value === 'boolean') return { type: 'bool' };
  return { type: 'string', multiline: typeof value === 'string' && value.includes('\n') };
}

/** Parse one YAML document that must be a mapping; the message says what is wrong when it is not. */
function parseObject(
  text: string,
  what: string
): { ok: true; value: Record<string, unknown> } | { ok: false; message: string } {
  let value: unknown;
  try {
    value = parse(text);
  } catch (err) {
    const message = errorMessage(err).split('\n')[0];
    return { ok: false, message: `${what} is not valid YAML: ${message}` };
  }
  if (!isRecord(value))
    return { ok: false, message: `${what} must be one object (key: value pairs)` };
  return { ok: true, value };
}

/**
 * The draft that turns the object `liveYaml` describes into the object `text` describes: the YAML tab's text read as edits, so
 * that an edit typed there and an edit made in the Overview are the same thing.
 *
 * Maps are walked down to their leaves; a list or a scalar is one entry (a list is written whole, as a table edit does), and a key
 * that is gone becomes `REMOVE`. Comments and spacing are not edits and are not in the result. Never throws.
 */
export function draftFromYaml(liveYaml: string, text: string): DraftFromYaml {
  const live = parseObject(liveYaml, 'The current manifest');
  if (!live.ok) return live;
  const typed = parseObject(text, 'The YAML');
  if (!typed.ok) return typed;
  // A Secret is never edited here, and a manifest typed over another kind of object must not turn into one.
  if (live.value.kind === 'Secret' || typed.value.kind === 'Secret') {
    return { ok: false, message: 'A Secret is not edited here' };
  }

  const changes: Array<{ path: EditPath; value: unknown }> = [];
  const walk = (before: unknown, after: unknown, path: EditPath) => {
    if (isRecord(before) && isRecord(after)) {
      for (const key of Object.keys(before)) {
        if (!(key in after)) changes.push({ path: [...path, key], value: REMOVE });
      }
      for (const key of Object.keys(after)) {
        if (key in before) walk(before[key], after[key], [...path, key]);
        else changes.push({ path: [...path, key], value: after[key] });
      }
      return;
    }
    if (!deepEqual(before, after)) changes.push({ path, value: after });
  };
  walk(live.value, typed.value, []);

  let draft = emptyDraft();
  try {
    for (const { path, value } of changes) {
      draft = setEntry(
        draft,
        { path, control: value === REMOVE ? { type: 'string' } : controlFor(value) },
        value,
        live.value,
        typeof live.value.kind === 'string' ? live.value.kind : undefined
      );
    }
  } catch (err) {
    return { ok: false, message: errorMessage(err) };
  }
  return { ok: true, draft };
}

/**
 * `text` says exactly what `draft` makes of the manifest `liveYaml`: the same document, whatever the comments, the spacing and the shape
 * of the entries (the Overview writes a whole map where the YAML view's edits are leaves).
 */
export function textMeansDraft(liveYaml: string, text: string, draft: Draft): boolean {
  const typed = parseObject(text, 'The YAML');
  const made = parseObject(applyDraft(liveYaml, draft).yaml, 'The manifest');
  return typed.ok && made.ok && deepEqual(typed.value, made.value);
}

/**
 * `next` with the `base` of every edit that `previous` already had at the same path. A base is the value the cluster had when the edit
 * began, which is what conflict detection compares to: a draft rebuilt from the YAML text must not forget it.
 */
export function keepBases(next: Draft, previous: Draft): Draft {
  if (previous.entries.size === 0) return next;
  const entries = new Map(next.entries);
  for (const [key, entry] of next.entries) {
    const same = previous.entries.get(key);
    if (same) {
      entries.set(key, { ...entry, base: same.base });
      continue;
    }
    // An edit inside a block the Overview wrote whole (a map, a list): its base is what that block held.
    for (const before of previous.entries.values()) {
      const depth = before.path.length;
      if (
        depth < entry.path.length &&
        before.path.every((step, i) => deepEqual(step, entry.path[i]))
      ) {
        const inside = entry.path.slice(depth);
        if (inside.every(step => typeof step === 'string')) {
          entries.set(key, { ...entry, base: readAt(before.base, inside) });
          break;
        }
      }
    }
  }
  return { entries };
}
