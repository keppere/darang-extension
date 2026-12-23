import { describe, expect, it } from 'vitest';
import { createInteractionStore } from './interactionStore';

describe('createInteractionStore', () => {
  it('isolates per-instance state and resets transient fields cleanly', () => {
    const storeA = createInteractionStore();
    const storeB = createInteractionStore();

    storeA.getState().setActiveToolId('rectangle');
    storeA.getState().setSelection(['r1']);
    storeA.getState().setToolLocked(true);
    storeA.getState().setSpacePressed(true);
    storeA.getState().setMarquee({ x: 0, y: 0, width: 10, height: 10 });

    expect(storeB.getState().activeToolId).toBe('select');
    expect(storeB.getState().selection).toEqual([]);
    expect(storeB.getState().toolLocked).toBe(false);

    storeA.getState().resetTransient();
    expect(storeA.getState().marquee).toBeUndefined();
    expect(storeA.getState().spacePressed).toBe(false);
    // Non-transient tool selection persists across resetTransient
    expect(storeA.getState().activeToolId).toBe('rectangle');
    expect(storeA.getState().selection).toEqual(['r1']);
  });
});
