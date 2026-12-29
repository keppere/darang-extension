// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const okp = <T>(data: T) => Promise.resolve({ success: true, data });
  w.window.electron = {
    sync: {
      loadTabs: () => okp(null),
      saveTabs: () => okp(undefined),
      loadTempOutput: () => okp(null),
      saveTempOutput: () => okp(undefined),
      clearTempOutput: () => okp(undefined)
    }
  };
});

import { closeHostTab, openHostExtensionTab } from '@host/renderer/cloudDocuments';
import { activateRendererExtensions } from '@host/renderer/lifecycle';
import { getManagedWhiteboard, releaseWhiteboardSession } from './tab/whiteboardSessionRegistry';
import { cancelWhiteboardAutosave } from './whiteboardAutosave';
import { readWhiteboardAiContent } from './whiteboardAiContext';
import { runWhiteboardAiAction } from './whiteboardAiActions';
import { useWhiteboardStore } from './whiteboard.store';

const { RENDERER_EXTENSIONS } = await import('@ext/registry/rendererPackaged');
const { assessActionRisk, describeApprovalReason } =
  await import('@renderer/components/ai/tools/riskAssessment');
activateRendererExtensions(RENDERER_EXTENSIONS);

describe('whiteboard AI renderer actions & context', () => {
  const openedTabIds: string[] = [];

  beforeEach(() => {
    openedTabIds.length = 0;
    useWhiteboardStore.setState({ entries: {} });
  });

  afterEach(() => {
    for (const tabId of openedTabIds) {
      cancelWhiteboardAutosave(tabId);
      releaseWhiteboardSession(tabId);
      closeHostTab(tabId);
    }
  });

  it('creates a whiteboard tab, populates elements, reads AI context, and runs full mutation lifecycle', async () => {
    const created = await runWhiteboardAiAction(
      {
        type: 'create_whiteboard',
        title: 'Service Map',
        elements: [
          { id: 'gw', type: 'rectangle', x: 20, y: 40, width: 150, height: 60, label: 'Gateway' },
          { id: 'svc', type: 'rectangle', x: 280, y: 40, width: 150, height: 60, label: 'Service' },
          { type: 'arrow', startElementId: 'gw', endElementId: 'svc', label: 'HTTP' }
        ]
      },
      { connId: '', db: '' }
    );
    const { tabId, elementIds } = created as { tabId: string; elementIds: string[] };
    openedTabIds.push(tabId);
    expect(elementIds).toHaveLength(3);

    const summary = readWhiteboardAiContent(tabId);
    expect(summary).toBeDefined();
    const parsed = JSON.parse(summary!) as {
      elementCount: number;
      elements: Array<{ id: string; label?: string }>;
    };
    expect(parsed.elementCount).toBe(3);
    expect(parsed.elements.map(e => e.label)).toEqual(['Gateway', 'Service', 'HTTP']);

    await runWhiteboardAiAction(
      {
        type: 'update_whiteboard_elements',
        tabId,
        updates: [{ id: 'gw', dx: 10, label: 'API Gateway' }]
      },
      { connId: '', db: '' }
    );
    expect(getManagedWhiteboard(tabId)?.session.getElement('gw')?.x).toBe(30);

    const grouped = await runWhiteboardAiAction(
      {
        type: 'group_whiteboard_elements',
        tabId,
        elementIds: ['gw', 'svc'],
        action: 'group'
      },
      { connId: '', db: '' }
    );
    expect((grouped as { groupId?: string }).groupId).toBeTruthy();

    await runWhiteboardAiAction(
      {
        type: 'delete_whiteboard_elements',
        tabId,
        elementIds: ['svc']
      },
      { connId: '', db: '' }
    );
    expect(getManagedWhiteboard(tabId)?.session.getElement('svc')).toBeUndefined();

    const cleared = await runWhiteboardAiAction(
      { type: 'clear_whiteboard', tabId },
      { connId: '', db: '' }
    );
    expect((cleared as { clearedCount: number }).clearedCount).toBeGreaterThan(0);
    expect(readWhiteboardAiContent(tabId)).toBe('');
  });

  it('rejects edits to a read-only whiteboard session', async () => {
    const tabId = openHostExtensionTab('whiteboard', { docId: '' }, { title: 'Locked' });
    openedTabIds.push(tabId);
    await runWhiteboardAiAction(
      {
        type: 'add_whiteboard_elements',
        tabId,
        elements: [{ type: 'rectangle', x: 0, y: 0, label: 'Initial' }]
      },
      { connId: '', db: '' }
    );
    getManagedWhiteboard(tabId)!.session.setReadOnly(true);

    await expect(
      runWhiteboardAiAction(
        {
          type: 'add_whiteboard_elements',
          tabId,
          elements: [{ type: 'rectangle', x: 200, y: 0 }]
        },
        { connId: '', db: '' }
      )
    ).rejects.toThrow(/read-only/i);
  });

  it('fails when the board has no room for the elements', async () => {
    const tabId = openHostExtensionTab('whiteboard', { docId: '' }, { title: 'Full' });
    openedTabIds.push(tabId);
    const add = () =>
      runWhiteboardAiAction(
        { type: 'add_whiteboard_elements', tabId, elements: [{ type: 'rectangle', x: 0, y: 0 }] },
        { connId: '', db: '' }
      );
    await add();
    const { session } = getManagedWhiteboard(tabId)!;
    const [element] = session.getElements();
    const elements = Array.from({ length: 10_000 }, (_, i) => ({ ...element, id: `r${i}` }));
    session.replaceScene({ ...session.getScene(), elements });
    await expect(add()).rejects.toThrow('10,001 elements');
  });

  it('assigns exact risk tiers and approval reasons for all whiteboard actions', () => {
    const ctx = { connId: '', db: '' };
    expect(assessActionRisk({ type: 'create_whiteboard', title: 'W' }, ctx, 'postgresql')).toBe(
      'safe'
    );
    expect(
      assessActionRisk(
        { type: 'add_whiteboard_elements', elements: [{ type: 'rectangle', x: 0, y: 0 }] },
        ctx,
        'postgresql'
      )
    ).toBe('safe');
    expect(
      assessActionRisk(
        { type: 'group_whiteboard_elements', elementIds: ['a', 'b'], action: 'group' },
        ctx,
        'postgresql'
      )
    ).toBe('safe');
    expect(
      assessActionRisk(
        { type: 'update_whiteboard_elements', updates: [{ id: 'a', dx: 1 }] },
        ctx,
        'postgresql'
      )
    ).toBe('write');
    expect(
      assessActionRisk({ type: 'delete_whiteboard_elements', elementIds: ['a'] }, ctx, 'postgresql')
    ).toBe('write');
    expect(assessActionRisk({ type: 'clear_whiteboard' }, ctx, 'postgresql')).toBe('destructive');

    expect(
      describeApprovalReason({ type: 'clear_whiteboard' }, 'destructive', ctx, 'postgresql')
    ).toBe('This removes every element from the whiteboard.');
  });
});
