import { describe, it, expect } from 'vitest';
import { stripAnsi } from './ansi';

describe('stripAnsi', () => {
  it('removes colours and styles', () => {
    expect(stripAnsi('\u001b[31mred\u001b[0m and \u001b[1;32mbold green\u001b[m')).toBe(
      'red and bold green'
    );
    expect(stripAnsi('\u001b[38;5;208morange\u001b[39m \u001b[38;2;1;2;3mrgb\u001b[0m')).toBe(
      'orange rgb'
    );
  });

  it('removes cursor and erase controls', () => {
    expect(stripAnsi('\u001b[2K\u001b[1Gprogress 50%')).toBe('progress 50%');
  });

  it('removes operating-system commands, ended by BEL or ST', () => {
    expect(stripAnsi('\u001b]0;title\u0007text')).toBe('text');
    expect(stripAnsi('\u001b]8;;https://example.com\u001b\\link\u001b]8;;\u001b\\')).toBe('link');
  });

  it('leaves ordinary text, unicode and brackets alone', () => {
    const text = 'héllo 世界 🚀 [INFO] a[0] = 1';
    expect(stripAnsi(text)).toBe(text);
  });
});
