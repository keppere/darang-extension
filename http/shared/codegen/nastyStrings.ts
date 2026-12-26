/** Challenging strings used across quoting tests for every target language. */
export const NASTY_STRINGS: readonly string[] = [
  '',
  'plain ascii',
  'single \'quote\' and "double" quote',
  'back\\slash and \\\\double\\\\ and trailing\\',
  'literal \\u000a and \\x22 and \\0',
  'line1\nline2\r\nline3\rbare-cr',
  'tab\there\vand\bform\ffeed',
  'nul\0before0and9\x01\x07\x1b\x1f\x7f',
  'interp ${process.exit(1)} and #{system} and %s %d %n {0} {name}',
  'triple """quotes""" and """"four"""" and end"',
  'backtick `whoami` and ``double``',
  'separators\u2028line\u2029paragraph',
  'emoji 😀🎉🚀 and CJK 日本語 and Latin-1 café naïve',
  'template {{baseUrl}}/items/{{id}}',
  'lone high \ud800 and lone low \udc00 and reversed \udc00\ud800',
  '{\n  "greeting": "hello",\n  "count": 42\n}',
  '{\n  "indented": "yes",\n  "note": "trailing space " \n}',
  '  {\n    "allIndented": true\n  }',
  '{\n  "escaped": "a\\"b\\\\c"\n}'
];
