// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: () => deepProxy,
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});
import { render, screen, cleanup } from '@testing-library/react';
import { TransformationEditor } from './TransformationEditor';
import type { DataTransformation } from '@shared/types/query.types';

afterEach(() => {
  cleanup();
});

describe('TransformationEditor - token and structural verification', () => {
  it('renders without any raw text-danger classes', () => {
    const transformations: DataTransformation[] = [
      {
        id: 'renameFields',
        options: { renameMap: { oldCol: 'newCol' } }
      },
      {
        id: 'filterByValue',
        options: { column: 'col1', operator: 'equals', value: 'foo' }
      }
    ];

    const { container } = render(
      <TransformationEditor
        transformations={transformations}
        setTransformations={vi.fn()}
        availableColumns={['col1', 'oldCol']}
      />
    );

    // Assert that text-danger does not exist in any element class
    const html = container.innerHTML;
    expect(html).not.toContain('text-danger');
    expect(html).not.toContain('hover:text-danger');

    // Assert that text-error is used for delete buttons
    const errorButtons = container.querySelectorAll('.text-error');
    expect(errorButtons.length).toBeGreaterThan(0);

    // Verify Add button is present
    expect(screen.getByText('Add')).toBeDefined();
    expect(screen.getByText('Add mapping')).toBeDefined();
  });
});
