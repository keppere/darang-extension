import { describe, expect, it } from 'vitest';
import { cdLine } from './shellQuote';

describe('cdLine', () => {
  it('quotes a folder so nothing in its name is run', () => {
    expect(cdLine('/srv/app')).toBe("cd -- '/srv/app'\r");
    expect(cdLine("/tmp/it's $(rm -rf ~) `id`")).toBe("cd -- '/tmp/it'\\''s $(rm -rf ~) `id`'\r");
    expect(cdLine('/-rf')).toBe("cd -- '/-rf'\r");
  });

  it('refuses a name with a line break or any control character', () => {
    expect(cdLine("/tmp/x'\nrm -rf /tmp/y\n'")).toBeNull();
    expect(cdLine('/tmp/a\rb')).toBeNull();
    expect(cdLine('/tmp/a\x1b[2J')).toBeNull();
    expect(cdLine('')).toBeNull();
  });

  it('sends no cd to a Windows server, whose shell may not honour the quotes', () => {
    expect(cdLine('/C:/Users/ada & calc')).toBeNull();
    expect(cdLine('D:\\data')).toBeNull();
  });
});
