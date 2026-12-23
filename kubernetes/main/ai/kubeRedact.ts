// ──────────────────────────────────────────────
// What of a Kubernetes object may reach the model.
//
// The worker already masks a Secret's values in every object and list it returns (client/redact.ts). This
// is the second pass, in main, on the text the assistant is about to see: a Secret again (the worker is
// not the only line of defence), a ConfigMap's values, a container's `env` values and arguments, and the
// last-applied annotation, which carries a whole manifest, env values included. Values that look like
// credentials by their name, or by their content (`redactSecrets`), become `[redacted]`.
// ──────────────────────────────────────────────

import { parse, parseAllDocuments, stringify } from 'yaml';
import { redactSecrets } from '@host/main/aiTools';
import { isSecret, REDACTED, toDisplayObject } from '../client/redact';
import { isRecord } from '@shared/utils/guards';

export const MASK = '[redacted]';

const LAST_APPLIED = 'kubectl.kubernetes.io/last-applied-configuration';

/** A name that says its value is a credential: `DB_PASSWORD`, `api-key`, `AUTH_TOKEN`. */
const SECRET_NAME =
  /pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth/i;

type Obj = Record<string, unknown>;
interface Counter {
  masked: number;
}

/** One name/value pair, as a container's `env` or a ConfigMap's `data` holds it. */
function maskPair(name: unknown, value: string, counter: Counter): string {
  if (value === '') return value;
  const out = typeof name === 'string' && SECRET_NAME.test(name) ? MASK : redactSecrets(value);
  if (out !== value) counter.masked++;
  return out;
}

/**
 * An `env` or ConfigMap value of any scalar type. YAML reads an unquoted `PIN: 123456` or `ENABLED_KEY: true`
 * as a number or a boolean, which must not slip past the name check (agy review B).
 */
function maskScalarPair(name: unknown, value: unknown, counter: Counter): unknown {
  if (typeof value === 'string') return maskPair(name, value, counter);
  if (
    (typeof value === 'number' || typeof value === 'boolean') &&
    typeof name === 'string' &&
    SECRET_NAME.test(name)
  ) {
    counter.masked++;
    return MASK;
  }
  return value;
}

function maskStrings(values: unknown[], counter: Counter): unknown[] {
  return values.map(v => {
    if (typeof v !== 'string') return v;
    const out = redactSecrets(v);
    if (out !== v) counter.masked++;
    return out;
  });
}

function walk(value: unknown, counter: Counter): unknown {
  if (Array.isArray(value)) return value.map(item => walk(item, counter));
  if (!isRecord(value)) return value;

  let object: Obj = value;
  if (isSecret(object)) {
    // Keys stay, every value and the last-applied annotation are masked.
    object = toDisplayObject(object) as Obj;
    counter.masked++;
  }
  const out: Obj = {};
  for (const [key, child] of Object.entries(object)) {
    if (key === 'env' && Array.isArray(child)) {
      out[key] = child.map(entry =>
        isRecord(entry) && 'value' in entry
          ? { ...entry, value: maskScalarPair(entry.name, entry.value, counter) }
          : walk(entry, counter)
      );
    } else if ((key === 'command' || key === 'args') && Array.isArray(child)) {
      out[key] = maskStrings(child, counter);
    } else if (object.kind === 'ConfigMap' && key === 'data' && isRecord(child)) {
      out[key] = Object.fromEntries(
        Object.entries(child).map(([k, v]) => [k, maskScalarPair(k, v, counter)])
      );
    } else if (object.kind === 'ConfigMap' && key === 'binaryData' && isRecord(child)) {
      out[key] = Object.fromEntries(Object.keys(child).map(k => [k, REDACTED]));
      counter.masked += Object.keys(child).length;
    } else if (key === 'annotations' && isRecord(child) && LAST_APPLIED in child) {
      out[key] = walk({ ...child, [LAST_APPLIED]: REDACTED }, counter);
      counter.masked++;
    } else {
      out[key] = walk(child, counter);
    }
  }
  return out;
}

/** An object (or a patch) with what must not be seen masked. */
export function maskObject(value: unknown): { value: unknown; masked: number } {
  const counter: Counter = { masked: 0 };
  return { value: walk(value, counter), masked: counter.masked };
}

/**
 * The text of one object as the worker printed it (YAML or JSON), masked and printed again in the same format.
 * Text that does not parse is not trusted: it goes through `redactSecrets` as it is.
 */
export function maskObjectText(
  text: string,
  format: 'yaml' | 'json'
): { text: string; masked: number } {
  try {
    const parsed: unknown = format === 'json' ? JSON.parse(text) : parse(text);
    const { value, masked } = maskObject(parsed);
    return {
      text: format === 'json' ? JSON.stringify(value, null, 2) : stringify(value, { lineWidth: 0 }),
      masked
    };
  } catch {
    const out = redactSecrets(text);
    return { text: out, masked: out === text ? 0 : 1 };
  }
}

/** A manifest of one or more `---` separated documents (what the assistant proposes to apply or create), masked. */
export function maskManifestText(text: string): { text: string; masked: number } {
  try {
    const docs = parseAllDocuments(text);
    if (docs.some(doc => doc.errors.length > 0)) throw new Error('not yaml');
    const counter: Counter = { masked: 0 };
    const printed = docs
      .map(doc => doc.toJS() as unknown)
      .filter(doc => doc !== null && doc !== undefined)
      .map(doc => stringify(walk(doc, counter), { lineWidth: 0 }));
    return { text: printed.join('---\n'), masked: counter.masked };
  } catch {
    const out = redactSecrets(text);
    return { text: out, masked: out === text ? 0 : 1 };
  }
}

// ── what an approval card shows ─────────────────────────────────────────────
//
// What the assistant is about to change must be readable by the person approving it, so the card hides
// ONE thing: a Secret's values (their size is shown instead). Everything else, a ConfigMap's
// `password:`, a container's env value, an argument, is shown as written. What is sent to the model and
// what the audit stores is still masked in full (`maskManifestText`, `redactSecrets`).

const sizeOf = (field: 'data' | 'stringData', value: unknown): string => {
  if (typeof value !== 'string') return '<value hidden>';
  const bytes = field === 'data' ? Buffer.from(value, 'base64').length : Buffer.byteLength(value);
  return `<${bytes} bytes hidden>`;
};

function hideSecretValues(value: unknown, found: { secrets: number }): unknown {
  if (Array.isArray(value)) return value.map(item => hideSecretValues(item, found));
  if (!isRecord(value)) return value;
  if (isSecret(value)) {
    found.secrets++;
    const copy: Obj = { ...value };
    for (const field of ['data', 'stringData'] as const) {
      const values = copy[field];
      if (isRecord(values)) {
        copy[field] = Object.fromEntries(
          Object.entries(values).map(([key, v]) => [key, sizeOf(field, v)])
        );
      }
    }
    if (isRecord(copy.metadata)) {
      const metadata = { ...copy.metadata };
      if (isRecord(metadata.annotations) && LAST_APPLIED in metadata.annotations) {
        metadata.annotations = { ...metadata.annotations, [LAST_APPLIED]: REDACTED };
      }
      copy.metadata = metadata;
    }
    return copy;
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, hideSecretValues(v, found)]));
}

/**
 * A manifest as the approval card shows it: Secret values replaced by their size, nothing else changed.
 * A manifest with no Secret comes back byte for byte. Text that does not parse is not trusted: if it
 * mentions a Secret it is masked in full, otherwise it is shown as it is.
 */
export function maskManifestForCard(text: string): string {
  try {
    const docs = parseAllDocuments(text);
    if (docs.some(doc => doc.errors.length > 0)) throw new Error('not yaml');
    const found = { secrets: 0 };
    const printed = docs
      .map(doc => doc.toJS() as unknown)
      .filter(doc => doc !== null && doc !== undefined)
      .map(doc => stringify(hideSecretValues(doc, found), { lineWidth: 0 }));
    return found.secrets === 0 ? text : printed.join('---\n');
  } catch {
    return /\bSecret\b/i.test(text) ? maskManifestText(text).text : text;
  }
}

/** A patch as the approval card shows it: only a Secret's patch has its values hidden. */
export function maskPatchForCard(patch: unknown, kind: string): unknown {
  if (kind.toLowerCase() !== 'secret' || !isRecord(patch)) return patch;
  const hadKind = 'kind' in patch;
  const out = hideSecretValues({ ...patch, kind: 'Secret' }, { secrets: 0 }) as Obj;
  if (!hadKind) delete out.kind;
  return out;
}

/**
 * What `kubectl` printed, as the model may see it: an object that parses as JSON or YAML goes through the
 * same masking as `kube_get`, and whatever else it printed (a table, `describe` text, a log) through
 * `redactSecrets`, which now also reads `NAME: x` / `value: y` pairs and `KEY:  value` lines.
 */
export function maskKubectlOutput(text: string): string {
  const trimmed = text.trimStart();
  let masked = text;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      masked = maskObjectText(text, 'json').text;
    } catch {
      masked = text;
    }
  } else if (/^(apiVersion|kind):/m.test(trimmed)) {
    // `kubectl get a,b -o yaml` can print several `---` documents: all of them, not the first only.
    masked = maskManifestText(text).text;
  }
  return redactSecrets(masked);
}
