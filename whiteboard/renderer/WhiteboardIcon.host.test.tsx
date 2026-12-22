// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { WhiteboardIcon } from './WhiteboardIcon';

describe('WhiteboardIcon', () => {
  afterEach(cleanup);

  it('draws in currentColor only, at the size it is given', () => {
    const { container } = render(<WhiteboardIcon width={16} height={16} />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('width')).toBe('16');
    expect(svg?.children.length).toBeGreaterThan(0);
    expect(svg?.outerHTML).not.toMatch(/#[0-9a-f]{3,8}|rgb\(|hsl\(/i);
  });
});
