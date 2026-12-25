import { describe, expect, it } from 'vitest';
import {
  checkByteLimit,
  checkJsonDepth,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_DEPTH,
  parseBoundedJson,
  sanitizeRecord
} from './bounds';
import { exportNoteText, importNoteText, type ExportNote, type ImportNote } from './importResult';

describe('importNoteText', () => {
  it('renders every note kind as a readable sentence', () => {
    const notes: ImportNote[] = [
      { kind: 'secrets-moved', count: 1 },
      { kind: 'secrets-moved', count: 3 },
      { kind: 'shell-expansion', count: 1 },
      { kind: 'shell-expansion', count: 2 },
      { kind: 'file-path-cleared', count: 1 },
      { kind: 'file-path-cleared', count: 4 },
      { kind: 'connection-option', name: '-k' },
      { kind: 'unknown-option', name: '--mystery' },
      { kind: 'invalid-option-value', name: '-m' },
      { kind: 'unsupported-auth', name: 'digest' },
      { kind: 'unsupported-auth', name: 'digest', count: 2 },
      { kind: 'unsupported-body', name: 'custom' },
      { kind: 'unsupported-body', name: 'custom', count: 3 },
      { kind: 'scripts-kept', count: 1 },
      { kind: 'scripts-kept', count: 5 },
      { kind: 'examples-left-out', count: 1 },
      { kind: 'examples-left-out', count: 2 },
      { kind: 'example-bodies-cut', count: 1 },
      { kind: 'example-bodies-left-out', count: 2 },
      { kind: 'graphql-converted', count: 1 },
      { kind: 'graphql-converted', count: 2 },
      { kind: 'disabled-secrets-skipped', count: 1 },
      { kind: 'disabled-secrets-skipped', count: 2 },
      { kind: 'credentials-in-body', count: 1 },
      { kind: 'credentials-in-body', count: 2 },
      { kind: 'secret-renamed', from: 'tok', to: 'tok_2' },
      { kind: 'only-first-command' },
      { kind: 'data-dropped', count: 1 },
      { kind: 'data-dropped', count: 2 },
      { kind: 'remote-reference', count: 1 },
      { kind: 'remote-reference', count: 3 },
      { kind: 'relative-server-url', count: 1 },
      { kind: 'relative-server-url', count: 2 },
      { kind: 'server-override', count: 1 },
      { kind: 'server-override', count: 4 },
      { kind: 'cookie-parameter', count: 1 },
      { kind: 'cookie-parameter', count: 2 },
      { kind: 'unsupported-security-scheme', name: 'openIdConnect' },
      { kind: 'unsupported-security-scheme', name: 'apiKey (cookie)', count: 2 },
      { kind: 'servers-skipped', count: 1 },
      { kind: 'servers-skipped', count: 15 },
      { kind: 'parameters-skipped', count: 1 },
      { kind: 'parameters-skipped', count: 9 },
      { kind: 'bodies-left-empty', count: 1 },
      { kind: 'bodies-left-empty', count: 40 },
      { kind: 'security-scheme-dropped', name: 'secondaryBearer' },
      { kind: 'security-scheme-dropped', name: 'secondaryBearer', count: 3 }
    ];
    for (const note of notes) {
      const sentence = importNoteText(note);
      expect(sentence.length).toBeGreaterThan(10);
      expect(sentence.endsWith('.')).toBe(true);
    }
    expect(importNoteText({ kind: 'connection-option', name: '--cacert' })).toContain('--cacert');
    expect(importNoteText({ kind: 'unknown-option', name: '--foo' })).toContain('--foo');
    expect(importNoteText({ kind: 'unsupported-auth', name: 'awsv4', count: 2 })).toContain('2');

    const exportNotes: ExportNote[] = [
      { kind: 'oauth2-omitted' },
      { kind: 'unsupported-auth-omitted' },
      { kind: 'unsupported-body-omitted' },
      { kind: 'basic-username-colon' },
      { kind: 'multipart-part-name-equals', name: 'a=b' },
      { kind: 'content-type-dropped', name: 'doc' },
      { kind: 'header-dropped', name: 'Bad Name' },
      { kind: 'unsupported-items-skipped', count: 1 },
      { kind: 'unsupported-items-skipped', count: 3 },
      { kind: 'folders-flattened', count: 1 },
      { kind: 'folders-flattened', count: 4 },
      { kind: 'checks-omitted', count: 1 }
    ];
    for (const note of exportNotes) {
      const sentence = exportNoteText(note);
      expect(sentence.length).toBeGreaterThan(10);
      expect(sentence.endsWith('.')).toBe(true);
    }
  });
});

describe('bounds', () => {
  it('rejects text exceeding 20 MB', () => {
    expect(checkByteLimit('a'.repeat(100))).toBeUndefined();
    expect(checkByteLimit('a'.repeat(MAX_IMPORT_BYTES + 1))).toBeDefined();
    // 3-byte UTF-8 character crosses 20 MB before string length does.
    expect(checkByteLimit('€'.repeat(Math.floor(MAX_IMPORT_BYTES / 3) + 1))).toBeDefined();
  });

  it('rejects JSON nested deeper than MAX_IMPORT_DEPTH without overflowing', () => {
    const deep = '['.repeat(5000) + ']'.repeat(5000);
    expect(checkJsonDepth(deep, MAX_IMPORT_DEPTH)).toBe(false);
    const parsed = parseBoundedJson(deep);
    expect(parsed.ok).toBe(false);
  });

  it('ignores brackets inside JSON strings when checking depth', () => {
    const bracketsInString = JSON.stringify({ text: '['.repeat(500) + '"{[\\"' });
    expect(checkJsonDepth(bracketsInString, MAX_IMPORT_DEPTH)).toBe(true);
    expect(parseBoundedJson(bracketsInString).ok).toBe(true);
  });

  it('strips prototype-polluting keys cleanly', () => {
    const parsed = JSON.parse('{"__proto__":{"polluted":true},"a":{"constructor":1},"ok":2}');
    const clean = sanitizeRecord(parsed as Record<string, unknown>);
    expect(Object.hasOwn(clean, '__proto__')).toBe(false);
    expect(clean.ok).toBe(2);
    expect(clean.a).toEqual({});
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
