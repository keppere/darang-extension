// ──────────────────────────────────────────────
// Take secrets out of text that is about to be stored or shown to a model.
//
// Not a security boundary on its own (the data policy decides what leaves the machine); this is the
// last pass over command lines, logs and file excerpts so the obvious credentials are not carried
// along: `password=…`, `Authorization: Bearer …`, private key blocks, cloud access keys, URLs with
// a password in them.
// ──────────────────────────────────────────────

const MASK = '[redacted]';

/** A name whose value is a secret. The words may sit anywhere in it (`DB_PASSWORD`, `authToken`). */
const SECRET_WORDS =
  'pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth';

/**
 * A value after a secret name. A quoted one may hold escaped quotes, may itself be escaped (JSON inside JSON text:
 * `\\"hunter2\\"`), and may lack its closing quote because the text was cut in the middle of it.
 */
const SECRET_VALUE = [
  String.raw`\\+"[^"]*(?:"|$)`,
  String.raw`"(?:\\[\s\S]|[^"\\])*\\?(?:"|$)`,
  String.raw`'(?:\\[\s\S]|[^'\\])*\\?(?:'|$)`,
  String.raw`[^\s,;&'"]+`
].join('|');

const RULES: [RegExp, string | ((...m: string[]) => string)][] = [
  // -----BEGIN … PRIVATE KEY----- … -----END … PRIVATE KEY-----
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY( BLOCK)?-----|$)/g,
    MASK
  ],
  // Authorization / Bearer / Basic headers
  [/(authorization\s*[:=]\s*)(bearer|basic|token)?\s*[^\s'"]+/gi, (_m, a) => `${a}${MASK}`],
  [/\b(bearer)\s+[A-Za-z0-9._~+/=-]{12,}/gi, (_m, a) => `${a} ${MASK}`],
  // scheme://user:password@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+(@)/gi, (_m, a, b) => `${a}${MASK}${b}`],
  // key=value / key: value for secret-looking keys (also --password foo, MYSQL_PWD=x). The key may be
  // quoted, as in JSON and Python dicts: {"password": "hunter2"}, {'auth':'x'}.
  [
    new RegExp(String.raw`((?:${SECRET_WORDS})[\w-]*\\*["']?\s*[=:]\s*)(${SECRET_VALUE})`, 'gi'),
    (_m, a) => `${a}${MASK}`
  ],
  [
    /(--?(?:pass(?:word)?|token|secret|api-?key)\s+)("[^"]*"|'[^']*'|\S+)/gi,
    (_m, a) => `${a}${MASK}`
  ],
  // Two lines (or two JSON keys) that make one secret: `name: DB_PASSWORD` then `value: x`.
  [
    /((?:["']?name["']?\s*:\s*["']?[\w.-]*(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|auth)[\w.-]*["']?\s*,?\s*)["']?value["']?\s*:\s*)("[^"\n]*"|'[^'\n]*'|[^\s,}]+)/gi,
    (_m, a) => `${a}${MASK}`
  ],
  // kubeconfig credentials: base64 blobs under well-known keys
  [
    /((?:client[_-]key[_-]data|client[_-]certificate[_-]data|certificate[_-]authority[_-]data)["']?\s*:\s*)["']?[A-Za-z0-9+/=_-]{8,}["']?/gi,
    (_m, a) => `${a}${MASK}`
  ],
  // curl -u user:pass, --user user:pass
  [/(\s(?:-u|--user)[\s=]+[^\s:'"]+:)("[^"]*"|'[^']*'|\S+)/g, (_m, a) => `${a}${MASK}`],
  // redis-cli -a pw, --pass pw // footprint-ignore: the redis-cli program, not the dialect
  [
    /(\bredis-cli\b[^\n;|&]*?\s(?:-a|--pass|--password)\s+)("[^"]*"|'[^']*'|\S+)/gi, // footprint-ignore: the redis-cli program
    (_m, a) => `${a}${MASK}`
  ],
  // .pgpass: host:port:database:user:password
  [
    /^([^\s:#]+|\*):(\d+|\*):([^\s:]+|\*):([^\s:]+|\*):(\S+)$/gm,
    (_m, h, p, d, u) => `${h}:${p}:${d}:${u}:${MASK}`
  ],
  // -pSECRET (the password is glued to the flag)
  [/(\bmysql\w*\b[^\n;|&]*?\s-p)(\S+)/gi, (_m, a) => `${a}${MASK}`],
  // Well-known token shapes
  [/\bA[SK]IA[0-9A-Z]{16}\b/g, MASK],
  // Stripe: secret, publishable, restricted keys and webhook secrets
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, MASK],
  [/\bwhsec_[A-Za-z0-9]{8,}\b/g, MASK],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})\b/g, MASK],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/g, MASK],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, MASK],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, MASK]
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of RULES) {
    out = out.replace(pattern, replacement as never);
  }
  return out;
}

const SECRET_NAME = new RegExp(String.raw`(?:${SECRET_WORDS}|credential)[\w-]*$`, 'i');

const isPlainObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

function parsedJson(text: string): unknown {
  if (!/^\s*[[{"]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined; // not JSON (or cut short): the text rules still apply to it
  }
}

/**
 * `redactSecrets` for a value that is not text yet: a row, a nested document. The value of a secret-looking name is
 * masked whole, at any depth, also inside a string that holds JSON. Do this before the value is encoded or cut
 * short: afterwards its quotes are escaped, or half a secret no longer looks like one.
 */
export function redactSecretValues(value: unknown, isSecret = false): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map(item => redactSecretValues(item, isSecret));
  if (isPlainObject(value)) {
    // One name and one value as a pair: { name: 'DB_PASSWORD', value: 'x' }.
    const label = value.name ?? value.key ?? value.field;
    const labelled = typeof label === 'string' && SECRET_NAME.test(label);
    return Object.fromEntries(
      Object.entries(value).map(([name, inner]) => [
        name,
        redactSecretValues(
          inner,
          isSecret || SECRET_NAME.test(name) || (labelled && name === 'value')
        )
      ])
    );
  }
  if (isSecret) return MASK;
  if (typeof value !== 'string') return value;
  const json = parsedJson(value);
  if (typeof json === 'object' || typeof json === 'string') {
    const before = JSON.stringify(json);
    const after = JSON.stringify(redactSecretValues(json));
    if (after !== before) return after;
  }
  return redactSecrets(value);
}
