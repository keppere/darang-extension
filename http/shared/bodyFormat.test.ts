import { describe, expect, it } from 'vitest';
import { bodyFormatOf, formatBody } from './bodyFormat';
import { formatJson } from './formatJson';

describe('bodyFormatOf', () => {
  it.each([
    ['application/json; charset=utf-8', '', 'json'],
    ['application/problem+json', '', 'json'],
    ['application/x-ndjson', '', 'json'],
    ['text/html', '{"a":1}', 'html'],
    ['image/svg+xml', '', 'xml'],
    [undefined, ' {"a":1}', 'json'],
    ['text/plain', '[1]', 'json'],
    ['text/plain', '<!DOCTYPE html><p>', 'html'],
    ['text/plain', '{{name}}', undefined],
    ['text/csv', '[1]', undefined]
  ])('takes %s that begins with %s as %s', (type, start, format) => {
    expect(bodyFormatOf(type, start)).toBe(format);
  });
});

describe('formatJson', () => {
  it('gives each value a line and keeps values as they are written', () => {
    const text = '{"id":12345678901234567890,"a":[],"b":{ },"c":[1.10,"x\\"{,"],"id":null}';
    expect(formatJson(text)).toBe(
      [
        '{',
        '  "id": 12345678901234567890,',
        '  "a": [],',
        '  "b": {},',
        '  "c": [',
        '    1.10,',
        '    "x\\"{,"',
        '  ],',
        '  "id": null',
        '}'
      ].join('\n')
    );
  });

  it('takes a masked value, one text per line, and a text that was cut off', () => {
    expect(formatJson('{"pin":••••}')).toBe('{\n  "pin": ••••\n}');
    expect(formatJson('{"a":1}\n{"a":2}')).toBe('{\n  "a": 1\n}\n{\n  "a": 2\n}');
    expect(formatJson('[1,{"a":2')).toBe('[\n  1,\n  {\n    "a": 2');
  });

  it.each([
    '',
    'hello',
    '<p>',
    '[1,]',
    '[1 2]',
    '{"a"}',
    '{1:2}',
    '[1}',
    ']',
    '[abc]',
    '{"a":1,,}'
  ])('leaves %j alone', text => expect(formatJson(text)).toBeUndefined());

  it('looks at the whole of a word', () => {
    expect(formatJson(`[${'1'.repeat(400)}x]`)).toBeUndefined();
    expect(formatJson(`[${'1'.repeat(500)}]`)).toContain('1'.repeat(500));
  });

  it('stops at brackets that would fill the memory', () => {
    expect(formatJson('['.repeat(2_000_000))).toBeUndefined();
  });
});

describe('formatting markup', () => {
  it('gives each element a line and a short text the one of its element', () => {
    const xml =
      '<?xml version="1.0"?><a x="1>2"><b>one</b><c/><d></d><!-- no --><e><f>2</f></e></a>';
    expect(formatBody(xml, 'xml')).toBe(
      [
        '<?xml version="1.0"?>',
        '<a x="1>2">',
        '  <b>one</b>',
        '  <c/>',
        '  <d></d>',
        '  <!-- no -->',
        '  <e>',
        '    <f>2</f>',
        '  </e>',
        '</a>'
      ].join('\n')
    );
  });

  it('knows the elements of HTML that have no end or whose text counts', () => {
    const html =
      '<!DOCTYPE html><DIV><br><img src=a><pre>  1\n  2</pre><script>if (a<b) c()</script></div>';
    expect(formatBody(html, 'html')).toBe(
      [
        '<!DOCTYPE html>',
        '<DIV>',
        '  <br>',
        '  <img src=a>',
        '  <pre>  1\n  2</pre>',
        '  <script>if (a<b) c()</script>',
        '</div>'
      ].join('\n')
    );
  });

  it('shows what does not end as text, and refuses text without markup', () => {
    expect(formatBody('<a>1 < 2</a><b "', 'xml')).toBe('<a>1 < 2</a>\n<b "');
    expect(formatBody('hello', 'xml')).toBeUndefined();
  });

  it('stops at text that would fill the memory once it is indented', () => {
    const deep = '<a>'.repeat(50);
    expect(formatBody(`${deep}<b/>${'a\n'.repeat(500_000)}`, 'xml')).toBeUndefined();
    const short = `<a>${'x'.repeat(4_999_990)}</a>`;
    expect(formatBody(short.repeat(9), 'xml')).toBeUndefined();
  });

  it('is done with hostile text at once', () => {
    const started = performance.now();
    formatBody('<a "'.repeat(300_000), 'xml');
    formatBody('<!--'.repeat(300_000), 'html');
    formatBody('</'.repeat(300_000), 'html');
    formatBody('<script>'.repeat(300_000), 'html');
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
