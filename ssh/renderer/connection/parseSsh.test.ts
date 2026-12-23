import { describe, expect, it } from 'vitest';
import { describeSshDraft, parseSsh } from './parseSsh';

// The paste box's cases are in src/components/connection/kinds/detectInput.test.ts; these are the direct callers'.
describe('parseSsh', () => {
  it('reads a command with spaces around it, as the "Paste an ssh command" prompt hands it over', () => {
    expect(parseSsh('  ssh -p 2222 me@box \n')).toEqual({ host: 'box', port: 2222, user: 'me' });
  });

  it('is null for text that is not an ssh command', () => {
    expect(parseSsh('   ')).toBeNull();
    expect(parseSsh('postgres://a@db/shop')).toBeNull();
  });
});

describe('describeSshDraft', () => {
  it('names the host, leaving out the default port and a missing user', () => {
    expect(describeSshDraft({ host: 'box', port: 2222, user: 'me' })).toBe('SSH host me@box:2222');
    expect(describeSshDraft({ host: 'box', port: 22 })).toBe('SSH host box');
  });
});
