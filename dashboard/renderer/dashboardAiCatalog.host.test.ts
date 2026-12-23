// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const handler: ProxyHandler<object> = {
    get: (_target, prop) => {
      if (prop === 'then') return undefined;
      return new Proxy(() => Promise.resolve(null), handler);
    }
  };
  w.window.electron = new Proxy({}, handler);
});
vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
vi.mock('@renderer/runtime/queryTab', () => ({ runQueryTab: vi.fn(), stopQuery: vi.fn() }));

import { actionCatalog } from '@shared/ai/actionCatalog';

const { activateRendererExtensions } = await import('@host/renderer/lifecycle');
const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
const { assessActionRisk, describeApprovalReason } =
  await import('@renderer/components/ai/tools/riskAssessment');

activateRendererExtensions(RENDERER_EXTENSIONS);

describe('dashboard AI action catalog & risk tiers', () => {
  const ctx = { connId: 'c1', db: 'shop' };

  it('pins exact risk tiers for all five dashboard actions', () => {
    expect(
      assessActionRisk({ type: 'create_dashboard', title: 'Sales', widgets: [] }, ctx, 'postgresql')
    ).toBe('write');

    expect(
      assessActionRisk(
        { type: 'add_dashboard_widgets', widgets: [{ type: 'table', sql: '' }] },
        ctx,
        'postgresql'
      )
    ).toBe('write');

    expect(
      assessActionRisk(
        { type: 'update_dashboard_widget', widgetId: 'w1', config: { title: 'Renamed' } },
        ctx,
        'postgresql'
      )
    ).toBe('write');

    expect(
      assessActionRisk({ type: 'delete_dashboard_widget', widgetId: 'w1' }, ctx, 'postgresql')
    ).toBe('write');

    expect(assessActionRisk({ type: 'delete_dashboard' }, ctx, 'postgresql')).toBe('destructive');
  });

  it('uses explicit approval reasons for destructive and widget delete actions', () => {
    expect(
      describeApprovalReason({ type: 'delete_dashboard' }, 'destructive', ctx, 'postgresql')
    ).toBe('This permanently deletes the entire dashboard and every widget on it.');

    expect(
      describeApprovalReason(
        { type: 'delete_dashboard_widget', widgetId: 'w1' },
        'write',
        ctx,
        'postgresql'
      )
    ).toBe('This removes one widget from the dashboard.');
  });

  it('elevates widget SQL risk when widget contains mutating SQL', () => {
    expect(
      assessActionRisk(
        {
          type: 'create_dashboard',
          title: 'Danger',
          widgets: [{ type: 'table', sql: 'DROP TABLE users' }]
        },
        ctx,
        'postgresql'
      )
    ).toBe('destructive');
    expect(actionCatalog().delete_dashboard.domain).toBe('dashboard');
  });
});
