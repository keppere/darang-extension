import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as monaco from 'monaco-editor';
import * as hostIpc from '@host/renderer/ipc';

import { redisQueryModes } from './queryModes';
import { confirmRedisCommand } from './redisConfirm';
import {
  clearRedisCommandDocsCache,
  createRedisCompletionProviders,
  loadRedisCommandDocs
} from './redisCompletion';

const NL = String.fromCharCode(10);

function makeModel(lines: string[]): monaco.editor.ITextModel {
  return {
    getLineContent: (lineNumber: number) => lines[lineNumber - 1] ?? '',
    getWordUntilPosition: (pos: { lineNumber: number; column: number }) => {
      const line = lines[pos.lineNumber - 1] ?? '';
      const before = line.slice(0, pos.column - 1);
      const match = /([A-Za-z0-9_.-]+)$/.exec(before);
      const word = match ? match[1] : '';
      return {
        word,
        startColumn: pos.column - word.length,
        endColumn: pos.column
      };
    },
    getWordAtPosition: (pos: { lineNumber: number; column: number }) => {
      const line = lines[pos.lineNumber - 1] ?? '';
      const idx = pos.column - 1;
      let start = idx;
      let end = idx;
      while (start > 0 && /[A-Za-z0-9_.-]/.test(line[start - 1])) start--;
      while (end < line.length && /[A-Za-z0-9_.-]/.test(line[end])) end++;
      const word = line.slice(start, end);
      if (!word) return null;
      return { word, startColumn: start + 1, endColumn: end + 1 };
    }
  } as unknown as monaco.editor.ITextModel;
}

const fakeMonaco = {
  languages: {
    CompletionItemKind: {
      Keyword: 17,
      Method: 0,
      Module: 8
    }
  }
} as unknown as typeof monaco;

describe('redis renderer queryModes', () => {
  let mockExtensionInvoke: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clearRedisCommandDocsCache();
    mockExtensionInvoke = vi.spyOn(hostIpc, 'extensionInvoke');
  });

  afterEach(() => {
    mockExtensionInvoke.mockRestore();
  });

  it('registers the redis query mode contribution with tokenizer, parser and risk hooks', () => {
    const mode = redisQueryModes.redis;
    expect(mode).toBeDefined();
    expect(mode?.label).toBe('Redis');
    expect(mode?.supportsParameters).toBe(false);
    expect(mode?.monacoLanguage).toBe('redis');
    expect(mode?.console?.parseBlocks('PING' + NL + 'GET a')).toHaveLength(2);
    expect(mode?.assessRisk?.('GET a')).toEqual({ risk: 'read' });
    expect(mode?.assessRisk?.('SET a 1')).toEqual({ risk: 'write', method: 'SET' });
    expect(mode?.assessRisk?.('FLUSHDB')).toEqual({ risk: 'destructive', method: 'FLUSHDB' });
  });

  it('returns confirmation copy only for curated destructive commands', () => {
    expect(confirmRedisCommand('GET a')).toBeNull();
    expect(confirmRedisCommand('SET a 1')).toBeNull();
    expect(confirmRedisCommand('EVAL "#!lua flags=no-writes' + NL + 'return 1" 0')).toBeNull();

    const flush = confirmRedisCommand('FLUSHALL');
    expect(flush?.title).toContain('FLUSHALL');
    expect(flush?.body).toMatch(/ALL databases/i);

    const keys = confirmRedisCommand('KEYS *');
    expect(keys?.title).toContain('KEYS');
    expect(keys?.body).toMatch(/SCAN/i);
    expect(keys?.changesNothing).toBe(true);
    expect(flush?.changesNothing).toBe(false);
    // The command that deletes is named, wherever it stands.
    expect(confirmRedisCommand(['KEYS *', 'SET a 1', 'FLUSHALL'].join(NL))?.title).toContain(
      'FLUSHALL'
    );
    expect(confirmRedisCommand(['KEYS *', 'SET a 1'].join(NL))?.title).toContain('KEYS');

    // When the connection turns off confirmDangerous, neither destructiveConfirm nor assessRisk asks.
    const noConfirmConfig = {
      id: 'c1',
      dialect: 'redis',
      redisOptions: { confirmDangerous: false }
    } as never;
    expect(confirmRedisCommand('FLUSHDB', noConfirmConfig)).toBeNull();
    expect(confirmRedisCommand('KEYS *', noConfirmConfig)).toBeNull();
    expect(redisQueryModes.redis?.assessRisk?.('FLUSHDB', noConfirmConfig)).toEqual({
      risk: 'write',
      method: 'FLUSHDB'
    });
    expect(redisQueryModes.redis?.assessRisk?.('KEYS *', noConfirmConfig)).toEqual({
      risk: 'read',
      method: 'KEYS'
    });
  });

  it('loads COMMAND DOCS once per connection, caches it, and falls back to static catalog on failure', async () => {
    mockExtensionInvoke.mockResolvedValueOnce([
      {
        name: 'CUSTOM.PING',
        syntax: 'CUSTOM.PING [msg]',
        summary: 'Server custom ping command',
        group: 'custom',
        since: '8.0.0',
        complexity: 'O(1)'
      }
    ]);

    const { completionProvider, hoverProvider } = createRedisCompletionProviders({
      monaco: fakeMonaco,
      getSchema: () => [],
      connectionId: 'conn-1',
      database: 'db0',
      loadColumns: async () => {}
    });

    const topItems = await completionProvider.provideCompletionItems(
      makeModel(['CUS']),
      { lineNumber: 1, column: 4 } as monaco.Position,
      {} as monaco.languages.CompletionContext,
      {} as monaco.CancellationToken
    );
    const labels = (topItems?.suggestions ?? []).map(s => s.label);
    expect(labels).toContain('CUSTOM.PING');
    expect(labels).toContain('GET');

    // Container subcommand completion
    const subItems = await completionProvider.provideCompletionItems(
      makeModel(['CONFIG ']),
      { lineNumber: 1, column: 8 } as monaco.Position,
      {} as monaco.languages.CompletionContext,
      {} as monaco.CancellationToken
    );
    const subLabels = (subItems?.suggestions ?? []).map(s => s.label);
    expect(subLabels).toContain('GET');
    expect(subLabels).toContain('SET');

    // Hover on server-provided command and container subcommand
    const customHover = await hoverProvider.provideHover(
      makeModel(['CUSTOM.PING hi']),
      { lineNumber: 1, column: 5 } as monaco.Position,
      {} as monaco.CancellationToken
    );
    expect(customHover?.contents[0]).toMatchObject({
      value: expect.stringContaining('Server custom ping command')
    });

    const configSetHover = await hoverProvider.provideHover(
      makeModel(['CONFIG SET save ""']),
      { lineNumber: 1, column: 9 } as monaco.Position,
      {} as monaco.CancellationToken
    );
    expect(configSetHover?.contents[0]).toMatchObject({
      value: expect.stringContaining('requires confirmation')
    });

    // Cached: redis:command-docs was invoked only once for conn-1.
    expect(mockExtensionInvoke).toHaveBeenCalledTimes(1);

    // Fallback when redis:command-docs rejects on another connection.
    mockExtensionInvoke.mockRejectedValueOnce(new Error('NOPERM'));
    const fallbackDocs = await loadRedisCommandDocs('conn-restricted');
    expect(fallbackDocs.get('GET')?.syntax).toBe('GET key');
  });
});
