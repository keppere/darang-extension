import type { HttpCollection } from '@ext/http/shared/collection.types';

export type Random = () => number;

/** The same numbers for the same seed, so that a failure can be repeated. */
export function seeded(seed: number): Random {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  ' ',
  '  ',
  '\t',
  '\n',
  '\n\n',
  '\r\n',
  '\r',
  '---',
  '...',
  '- ',
  ': ',
  ' #',
  '#',
  '{',
  '}',
  '[',
  ']',
  '"',
  "'",
  '\\',
  '|',
  '>',
  '%',
  '@',
  '`',
  '&a',
  '*a',
  '!t',
  '<<',
  '=======',
  '<<<<<<< ',
  '{{token}}',
  'null',
  'true',
  '1.10',
  '0',
  '👩‍👩‍👧',
  'é',
  'e\u0301',
  '日本',
  '\u2028',
  '\u0085',
  '\ufeff',
  '\ud800',
  '\0',
  'word',
  'x'.repeat(300),
  '/',
  '..'
];

const pick = <T>(random: Random, list: readonly T[]): T => list[Math.floor(random() * list.length)];

export const randomText = (random: Random): string =>
  Array.from({ length: Math.floor(random() * 8) }, () => pick(random, PIECES)).join('');

const NAMES = [
  'List',
  'list',
  'LIST',
  'CON',
  'nul.txt',
  'folder',
  'collection',
  '.git',
  'é',
  'e\u0301',
  '',
  'a/b',
  '..'
];

function randomRequest(random: Random): unknown {
  const text = (): string => randomText(random);
  const field = (id: string) => ({
    id,
    name: text(),
    value: text(),
    ...(random() < 0.3 && { enabled: false })
  });
  const bodies: unknown[] = [
    undefined,
    { kind: 'json', text: text() },
    { kind: 'text', text: text(), contentType: 'text/x' },
    { kind: 'form', fields: [field('a'), field('b')] },
    {
      kind: 'multipart',
      parts: [
        { kind: 'text', id: 'p', name: text(), value: text() },
        { kind: 'later', id: 'q', extra: [text()] }
      ]
    },
    { kind: 'graph', query: text(), later: { deep: [1, null, text()] } }
  ];
  const auths: unknown[] = [
    undefined,
    { kind: 'inherit' },
    { kind: 'bearer', token: '{{token}}' },
    {
      kind: 'jwt',
      algorithm: 'HS256',
      key: '{{key}}',
      claims: text(),
      header: text(),
      lifetimeSeconds: 60
    },
    { kind: 'future', secretRef: text() }
  ];
  return {
    method: pick(random, ['GET', 'POST', 'X-ODD']),
    url: text(),
    params: [field('p')],
    headers: [],
    body: pick(random, bodies),
    auth: pick(random, auths),
    ...(random() < 0.3 && { settings: { timeoutMs: 5000, followRedirects: false } }),
    ...(random() < 0.3 && { futureField: { text: text() } })
  };
}

/** A collection as a document can hold it: strange names and texts, kinds and fields of a later version, any order. */
export function randomCollection(random: Random, size: number): HttpCollection {
  const folders: (string | undefined)[] = [undefined, undefined];
  const items = Array.from({ length: size }, (_, index) => {
    const parentId = pick(random, folders);
    const common = {
      id: `id-${index}`,
      name: random() < 0.6 ? pick(random, NAMES) : randomText(random),
      ...(parentId !== undefined && { parentId })
    };
    const kind = random();
    if (kind < 0.35) {
      folders.push(common.id);
      return {
        ...common,
        kind: 'folder',
        docs: { markdown: randomText(random) },
        ...(random() < 0.3 && { environment: { environmentId: 'e1' } })
      };
    }
    if (kind < 0.45) {
      if (random() < 0.5) folders.push(common.id);
      return { ...common, kind: 'socket', frames: [randomText(random)] };
    }
    return {
      ...common,
      kind: 'request',
      request: randomRequest(random),
      ...(random() < 0.3 && {
        environment: {
          environmentId: 'e2',
          values: [{ id: 'v', name: 'limit', value: randomText(random) }],
          later: true
        }
      }),
      ...(random() < 0.4 && {
        checks: [
          { kind: 'status', id: 'c', operator: 'equals', expected: '200' },
          { kind: 'later', id: 'd', rule: randomText(random) },
          {
            kind: 'database',
            id: 'q',
            connectionId: 'c1',
            database: 'shop',
            query: { text: randomText(random) },
            measure: 'first-value',
            operator: 'contains',
            expected: randomText(random),
            waitMs: 5000
          }
        ],
        captures: [{ kind: 'body', id: 'e', variable: 'token', path: 'data.token' }],
        scripts: {
          before: { text: randomText(random), later: randomText(random) },
          ...(random() < 0.5 && { after: { text: randomText(random) } }),
          later: { text: randomText(random) }
        },
        examples: [
          {
            id: 'x',
            name: randomText(random),
            status: 200,
            statusText: 'OK',
            headers: [{ id: 'h', name: 'Content-Type', value: 'text/plain' }],
            body: randomText(random)
          }
        ]
      })
    };
  });
  return {
    type: 'http-collection',
    version: 1,
    variables: [{ id: 'v', name: 'host', value: randomText(random) }],
    items,
    laterSetting: { on: true }
  } as unknown as HttpCollection;
}
