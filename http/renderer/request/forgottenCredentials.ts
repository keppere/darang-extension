import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';

const log = rootLog.child('http-credentials');
const STORAGE_KEY = 'darang:http:held-credentials';

/**
 * Which fields have a typed credential that is only in memory, by place. The credential itself is never stored: this is
 * how the next start knows that an empty field is one that was forgotten, not one that was left empty.
 */
export type FieldsByPlace = Readonly<Record<string, readonly string[]>>;

export function readHeldFields(): FieldsByPlace {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return {};
    return Object.fromEntries(
      Object.entries(stored).map(([place, fields]: [string, unknown]) => [
        place,
        Array.isArray(fields) ? fields.filter(field => typeof field === 'string') : []
      ])
    );
  } catch (err) {
    log.warn('The list of typed credentials could not be read', { reason: errorMessage(err) });
    return {};
  }
}

/** Another window changed which there are. */
export function onHeldFieldsChange(listener: (stored: FieldsByPlace) => void): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('storage', ({ key }) => {
    if (key === STORAGE_KEY) listener(readHeldFields());
  });
}

/** Of one place, beside what another window stored of others since. */
export function storeHeldFields(place: string, fields: readonly string[]): void {
  try {
    const { [place]: _before, ...others } = readHeldFields();
    const all = fields.length > 0 ? { ...others, [place]: fields } : others;
    if (Object.keys(all).length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch (err) {
    log.warn('The list of typed credentials could not be stored', { reason: errorMessage(err) });
  }
}
