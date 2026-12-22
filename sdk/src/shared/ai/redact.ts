// ──────────────────────────────────────────────
// Take secrets out of text that is about to be stored or shown to a model.
//
// Not a security boundary on its own (the data policy decides what leaves the machine); this is the
// last pass over command lines, logs and file excerpts so the obvious credentials are not carried
// along: `password=…`, `Authorization: Bearer …`, private key blocks, cloud access keys, URLs with
// a password in them.
// ──────────────────────────────────────────────

const MASK = '[redacted]';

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
    /((?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|auth)[\w-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&'"]+)/gi,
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
