import type * as monaco from 'monaco-editor';
import { ESQL_COMMANDS, ESQL_FUNCTIONS, ESQL_KEYWORDS } from './keywords/esql';

export const ES_DSL_TOKENIZER: monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.es-dsl',
  ignoreCase: true,
  keywords: ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'true', 'false', 'null'],
  tokenizer: {
    root: [
      [/#.*$/, 'comment'],
      [/(^|\s)\/\/.*$/, 'comment'],
      [/\/\*/, { token: 'comment', next: '@blockComment' }],
      [/"""/, { token: 'string', next: '@rawString' }],

      [/^(GET|POST|PUT|DELETE|HEAD)\b/, 'keyword'],

      [/"([^"\\]|\\.)*"/, 'string'],
      [/'([^'\\]|\\.)*'/, 'string'],

      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],

      [/\b(GET|POST|PUT|DELETE|HEAD|true|false|null)\b/, 'keyword'],

      [/[{}[\],:]/, 'delimiter'],

      [/[a-zA-Z0-9_.*\-?&=/%+]+/, 'identifier']
    ],
    blockComment: [
      [/\*\//, { token: 'comment', next: '@pop' }],
      [/./, 'comment']
    ],
    rawString: [
      [/"""/, { token: 'string', next: '@pop' }],
      [/./, 'string']
    ]
  }
};

export const ESQL_TOKENIZER: monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.esql',
  ignoreCase: true,
  keywords: Array.from(new Set([...ESQL_COMMANDS.map(c => c.name), ...ESQL_KEYWORDS])),
  functions: ESQL_FUNCTIONS.map(f => f.name),
  operators: ['|', '==', '!=', '<>', '<', '<=', '>', '>=', '+', '-', '*', '/', '%', '='],
  tokenizer: {
    root: [
      [/\s+/, ''],
      [/\/\/.*$/, 'comment'],
      [/--.*$/, 'comment'],
      [/#.*$/, 'comment'],
      [/\/\*/, { token: 'comment', next: '@blockComment' }],
      [/'/, { token: 'string', next: '@stringSingle' }],
      [/"/, { token: 'string', next: '@stringDouble' }],
      [/`[^`]*`/, 'identifier'],
      [/-?\b\d+(\.\d+)?([eE][+-]?\d+)?\b/, 'number'],
      [/\|/, 'operator'],
      [/[=<>!+\-*/%]+/, 'operator'],
      [/[.,;:()[\]{}]/, 'delimiter'],
      [
        /\b[A-Z_][A-Z0-9_]*(?=\s*\()/i,
        {
          cases: {
            '@functions': 'predefined',
            '@keywords': 'keyword',
            '@default': 'identifier'
          }
        }
      ],
      [
        /\b[A-Z_][A-Z0-9_]*\b/i,
        {
          cases: {
            '@keywords': 'keyword',
            '@default': 'identifier'
          }
        }
      ]
    ],
    stringSingle: [
      [/[^'\\]+/, 'string'],
      [/\\./, 'string.escape'],
      [/'/, { token: 'string', next: '@pop' }]
    ],
    stringDouble: [
      [/[^"\\]+/, 'string'],
      [/\\./, 'string.escape'],
      [/"/, { token: 'string', next: '@pop' }]
    ],
    blockComment: [
      [/[^/*]+/, 'comment'],
      [/\*\//, { token: 'comment', next: '@pop' }],
      [/[/*]/, 'comment']
    ]
  }
};
