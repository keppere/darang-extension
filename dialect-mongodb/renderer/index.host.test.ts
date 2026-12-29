// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { manifest } from '../manifest';

// The pack reaches the host's stores, which read the bridge as they load.
vi.hoisted(() => {
  const bridge: unknown = new Proxy(() => undefined, { get: () => bridge, apply: () => bridge });
  vi.stubGlobal('electron', bridge);
});

const { mongoRenderer } = await import('./index');

describe('mongoRenderer', () => {
  it('declares every saved tab kind in the manifest, so a restored tab finds it', () => {
    const register = vi.fn();
    mongoRenderer.activate?.({
      dialects: { register: vi.fn() },
      tabKinds: { register },
      appEffects: { register: vi.fn() }
    } as unknown as Parameters<NonNullable<typeof mongoRenderer.activate>>[0]);
    const persisted = register.mock.calls.map(([kind]) => kind).filter(kind => kind.persisted);
    expect(persisted.length).toBeGreaterThan(0);
    for (const kind of persisted) expect(manifest.activation).toContain(`onTabKind:${kind.id}`);
  });
});
