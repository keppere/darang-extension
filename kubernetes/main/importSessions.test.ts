import { describe, it, expect } from 'vitest';
import { ImportSessions, type ImportSession } from './importSessions';

const session = (label: string): ImportSession => ({ doc: {}, fromFile: false, label });

describe('ImportSessions', () => {
  it('hands back what was put, under an unguessable handle', () => {
    const s = new ImportSessions();
    const a = s.put(session('a'));
    const b = s.put(session('b'));
    expect(a).not.toBe(b);
    expect(s.get(a).label).toBe('a');
    expect(() => s.get('nope')).toThrow(/no longer loaded/);
  });

  it('expires a session after its lifetime', () => {
    let now = 1000;
    const s = new ImportSessions(500, 8, () => now);
    const h = s.put(session('a'));
    now = 1499;
    expect(s.get(h).label).toBe('a');
    now = 1500;
    expect(() => s.get(h)).toThrow(/no longer loaded/);
  });

  it('keeps a bounded number, dropping the oldest', () => {
    const s = new ImportSessions(10_000, 2, () => 0);
    const a = s.put(session('a'));
    const b = s.put(session('b'));
    const c = s.put(session('c'));
    expect(() => s.get(a)).toThrow();
    expect(s.get(b).label).toBe('b');
    expect(s.get(c).label).toBe('c');
  });

  it('forgets a session when dropped', () => {
    const s = new ImportSessions();
    const h = s.put(session('a'));
    s.drop(h);
    expect(() => s.get(h)).toThrow();
  });
});
