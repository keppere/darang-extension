import { describe, expect, it } from 'vitest';
import { WHITEBOARD_MAX_PUSH_BYTES } from './limits';
import { WHITEBOARD_FORMAT_VERSION, WHITEBOARD_SCENE_TYPE } from '@ext/whiteboard/shared/format';
import { whiteboardDocumentKind, whiteboardDocumentSyncPolicy } from './index';

describe('whiteboard shared document kind', () => {
  it('defines labels and seed content matching the whiteboard format', () => {
    expect(whiteboardDocumentKind.id).toBe('whiteboard');
    expect(whiteboardDocumentKind.label).toBe('Whiteboard');
    expect(whiteboardDocumentKind.pluralLabel).toBe('Whiteboards');

    const seeded = JSON.parse(whiteboardDocumentKind.seedContent('Board', '2026-11-29T00:00:00Z'));
    expect(seeded).toEqual({
      type: WHITEBOARD_SCENE_TYPE,
      version: WHITEBOARD_FORMAT_VERSION,
      elements: []
    });
  });

  it('exposes process-neutral conflict-aware sync policy with 1.8 MB push limit', () => {
    expect(whiteboardDocumentSyncPolicy.conflictAware).toBe(true);
    expect(whiteboardDocumentSyncPolicy.pushCleanStrategy).toBe('cas-with-base');
    expect(whiteboardDocumentSyncPolicy.maxPushBytes).toBe(WHITEBOARD_MAX_PUSH_BYTES);

    const inputA = whiteboardDocumentSyncPolicy.baseHashInput?.({
      name: 'Board A',
      content: '{"elements":[]}'
    });
    const inputB = whiteboardDocumentSyncPolicy.baseHashInput?.({
      name: 'Board B',
      content: '{"elements":[]}'
    });
    expect(inputA).toBeDefined();
    expect(inputA).not.toBe(inputB);
  });
});
