// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { KubeTabHeader } from './KubeTabHeader';

afterEach(cleanup);

describe('KubeTabHeader', () => {
  it('renders all pieces when provided', () => {
    render(
      <KubeTabHeader
        icon={<span data-testid="test-icon">Icon</span>}
        title="my-pod"
        monoTitle
        kindBadge="Pod"
        secondaryInfo="default · my-cluster"
        alert={<span data-testid="test-alert">Deleted</span>}
        readOnly
        actions={<button type="button">Refresh</button>}
      >
        <span data-testid="test-child">Child</span>
      </KubeTabHeader>
    );

    const header = screen.getByTestId('kube-tab-header');
    expect(header).toBeDefined();
    expect(screen.getByTestId('test-icon')).toBeDefined();
    expect(screen.getByText('my-pod')).toBeDefined();
    expect(screen.getByText('Pod')).toBeDefined();
    expect(screen.getByText('default · my-cluster')).toBeDefined();
    expect(screen.getByTestId('test-alert')).toBeDefined();
    expect(screen.getByText('Read-only')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDefined();
    expect(screen.getByTestId('test-child')).toBeDefined();
  });

  it('omits optional pieces when not provided', () => {
    render(<KubeTabHeader title="simple-title" />);

    expect(screen.getByText('simple-title')).toBeDefined();
    expect(screen.queryByText('Read-only')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('applies mono font to title when monoTitle is true', () => {
    const { rerender } = render(<KubeTabHeader title="plain-title" />);
    expect(screen.getByText('plain-title').className).not.toContain('font-mono');

    rerender(<KubeTabHeader title="mono-title" monoTitle />);
    expect(screen.getByText('mono-title').className).toContain('font-mono');
  });

  it('badge and read-only pill do not carry truncate, while title and secondary info do', () => {
    render(
      <KubeTabHeader
        title="truncating-title"
        kindBadge="Deployment"
        secondaryInfo="kube-system · cluster-alpha"
        readOnly
      />
    );

    const titleEl = screen.getByText('truncating-title');
    const secondaryInfoEl = screen.getByText('kube-system · cluster-alpha');
    const kindBadgeEl = screen.getByText('Deployment');
    const readOnlyEl = screen.getByText('Read-only');

    // Title and secondary info carry truncate
    expect(titleEl.className).toContain('truncate');
    expect(secondaryInfoEl.className).toContain('truncate');

    // Kind badge and read-only pill do not carry truncate
    expect(kindBadgeEl.className).not.toContain('truncate');
    expect(readOnlyEl.className).not.toContain('truncate');

    // Non-shrinking elements carry shrink-0
    expect(kindBadgeEl.className).toContain('shrink-0');
    expect(readOnlyEl.className).toContain('shrink-0');
  });
});
