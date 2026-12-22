// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearStoredWhiteboardViewport,
  loadStoredWhiteboardViewport,
  saveStoredWhiteboardViewport
} from './whiteboardViewportStorage';

describe('whiteboardViewportStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('saves, loads, and clears per-document viewport cleanly', () => {
    saveStoredWhiteboardViewport('doc-1', { scrollX: -120, scrollY: 45, zoom: 1.5 });
    expect(loadStoredWhiteboardViewport('doc-1')).toEqual({
      scrollX: -120,
      scrollY: 45,
      zoom: 1.5
    });
    expect(loadStoredWhiteboardViewport('doc-2')).toBeUndefined();

    clearStoredWhiteboardViewport('doc-1');
    expect(loadStoredWhiteboardViewport('doc-1')).toBeUndefined();
  });

  it('rejects malformed or non-positive viewport values', () => {
    localStorage.setItem('darang:wb:viewport:bad', '{"scrollX":0,"scrollY":0,"zoom":0}');
    expect(loadStoredWhiteboardViewport('bad')).toBeUndefined();

    localStorage.setItem('darang:wb:viewport:corrupt', '{not json');
    expect(loadStoredWhiteboardViewport('corrupt')).toBeUndefined();
  });

  it('handles storage quota or security errors without throwing', () => {
    vi.stubGlobal('localStorage', {
      length: 0,
      clear: vi.fn(),
      key: vi.fn(() => null),
      removeItem: vi.fn(),
      setItem: () => {
        throw new DOMException('QuotaExceededError');
      },
      getItem: () => {
        throw new DOMException('SecurityError');
      }
    });

    expect(() =>
      saveStoredWhiteboardViewport('doc-1', { scrollX: 1, scrollY: 2, zoom: 1 })
    ).not.toThrow();
    expect(loadStoredWhiteboardViewport('doc-1')).toBeUndefined();
  });
});
