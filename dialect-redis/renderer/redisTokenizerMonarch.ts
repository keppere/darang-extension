// ──────────────────────────────────────────────
// redisTokenizerMonarch.ts — Monaco Monarch syntax highlighter for the `redis` console mode.
// ──────────────────────────────────────────────

import type * as monaco from 'monaco-editor';
import { REDIS_CONTAINER_COMMANDS, STATIC_REDIS_COMMAND_DOCS } from '@ext/dialect-redis/shared';

const REDIS_COMMANDS: string[] = Array.from(
  new Set([
    ...STATIC_REDIS_COMMAND_DOCS.map(d => d.name.split(' ')[0]),
    ...REDIS_CONTAINER_COMMANDS
  ])
);

const REDIS_OPTION_KEYWORDS: string[] = [
  'NX',
  'XX',
  'EX',
  'PX',
  'EXAT',
  'PXAT',
  'KEEPTTL',
  'GET',
  'GT',
  'LT',
  'CH',
  'INCR',
  'WITHSCORES',
  'WITHSCORE',
  'BYSCORE',
  'BYLEX',
  'REV',
  'LIMIT',
  'MATCH',
  'COUNT',
  'TYPE',
  'BLOCK',
  'STREAMS',
  'NOACK',
  'MKSTREAM',
  'NOMKSTREAM',
  'MAXLEN',
  'MINID',
  'ASYNC',
  'SYNC',
  'ASC',
  'DESC',
  'ALPHA',
  'STORE',
  'PERSIST',
  'COPY',
  'REPLACE',
  'NOVALUES',
  'FULL',
  'SOFT',
  'HARD',
  'NOW',
  'FORCE',
  'ABORT',
  'SAVE',
  'NOSAVE'
];

export const REDIS_MONARCH_TOKENIZER: monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.redis',
  ignoreCase: true,
  commands: REDIS_COMMANDS,
  optionKeywords: REDIS_OPTION_KEYWORDS,
  tokenizer: {
    root: [
      [/^\s*#.*$/, 'comment'],
      [/\s+/, 'white'],
      [/"/, { token: 'string.quote', bracket: '@open', next: '@doubleString' }],
      [/'/, { token: 'string.quote', bracket: '@open', next: '@singleString' }],
      [/[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?=\s|$)/i, 'number'],
      [/[+-]?inf(?=\s|$)/i, 'number'],
      [
        /[A-Za-z_][A-Za-z0-9_.-]*/,
        {
          cases: {
            '@commands': 'keyword',
            '@optionKeywords': 'type',
            '@default': 'identifier'
          }
        }
      ]
    ],
    doubleString: [
      [/[^\\"]+/, 'string'],
      [/\\(?:x[0-9a-fA-F]{2}|[nrtba"\\])/, 'string.escape'],
      [/\\./, 'string.escape'],
      [/"/, { token: 'string.quote', bracket: '@close', next: '@pop' }]
    ],
    singleString: [
      [/[^\\']+/, 'string'],
      [/\\'/, 'string.escape'],
      [/\\/, 'string'],
      [/'/, { token: 'string.quote', bracket: '@close', next: '@pop' }]
    ]
  }
};
