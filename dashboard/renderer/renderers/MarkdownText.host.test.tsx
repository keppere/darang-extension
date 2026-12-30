// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownText } from './MarkdownText';

describe('MarkdownText', () => {
  it('draws headings, lists, tables, code and links', () => {
    const { container } = render(
      <MarkdownText
        text={
          '# Sales\n\n**Up** 5%\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[docs](https://example.com)'
        }
      />
    );
    expect(container.querySelector('h1')?.textContent).toBe('Sales');
    expect(container.querySelector('strong')?.textContent).toBe('Up');
    expect([...container.querySelectorAll('li')].map(li => li.textContent)).toEqual(['one', 'two']);
    expect(container.querySelector('td')?.textContent).toBe('1');
    expect(screen.getByText('docs').getAttribute('href')).toBe('https://example.com');
  });

  it('shows HTML as it was typed, and loads and runs nothing', () => {
    const { container } = render(
      <MarkdownText
        text={
          '<img src=x onerror=alert(1)>\n\nHi <b onclick="x()">there</b>\n\n![pixel](https://example.com/p.png)\n\n[run](javascript:alert(1))'
        }
      />
    );
    expect(container.querySelector('img, script, b, a')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.textContent).toContain('pixel');
    expect(container.textContent).toContain('run');
  });
});
