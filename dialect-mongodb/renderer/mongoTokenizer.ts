import type * as monaco from 'monaco-editor';

/** Colours for shell syntax: `db` and literals, methods, `$operators`, constructors, field names. */
export const mongoTokenizer: monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.mongo',
  literals: ['true', 'false', 'null', 'undefined', 'new', 'NaN', 'Infinity', 'db'],
  tokenizer: {
    root: [
      [/\/\/.*$/, 'comment'],
      [/\/\*/, 'comment', '@comment'],
      [/"\$?(?:[^"\\]|\\.)*"(?=\s*:)/, 'type'],
      [/'\$?(?:[^'\\]|\\.)*'(?=\s*:)/, 'type'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/'(?:[^'\\]|\\.)*'/, 'string'],
      [/\/(?![/*\s])(?:[^/\\\n]|\\.)+\/[a-z]*/, 'string'],
      [/\$[a-zA-Z]\w*/, 'keyword'],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
      [/[a-zA-Z_]\w*(?=\s*\()/, { cases: { '@literals': 'keyword', '@default': 'predefined' } }],
      [/[a-zA-Z_]\w*(?=\s*:)/, 'type'],
      [/[a-zA-Z_]\w*/, { cases: { '@literals': 'keyword', '@default': 'identifier' } }],
      [/[{}()[\],.:;]/, 'delimiter']
    ],
    comment: [
      [/\*\//, 'comment', '@pop'],
      [/[^*]+|\*/, 'comment']
    ]
  }
};
