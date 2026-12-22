// ──────────────────────────────────────────────
// redisCompletion.ts — Monaco completion and hover providers for the `redis` query mode.
//
// Reads `COMMAND DOCS` once per connection via `redis:command-docs` and merges it over the
// static fallback catalog; falls back silently to the static catalog when the server refuses it.
// ──────────────────────────────────────────────

import type * as monaco from 'monaco-editor';
import type { QueryModeCompletionContext } from '@host/renderer/dialects';
import {
  REDIS_CONTAINER_COMMANDS,
  STATIC_REDIS_COMMAND_DOCS,
  mergeCommandDocs,
  requiresRedisConfirmation,
  type RedisCommandDoc
} from '@ext/dialect-redis/shared';

const docsCacheByConnection = new Map<string, Promise<Map<string, RedisCommandDoc>>>();
const staticDocsMap = mergeCommandDocs([], STATIC_REDIS_COMMAND_DOCS);

/** Clears the per-connection `COMMAND DOCS` cache (for tests or reconnects). */
export function clearRedisCommandDocsCache(connectionId?: string): void {
  if (connectionId) {
    docsCacheByConnection.delete(connectionId);
  } else {
    docsCacheByConnection.clear();
  }
}

/** Fetches and caches merged `COMMAND DOCS` once per connection, falling back to the static catalog. */
export function loadRedisCommandDocs(connectionId: string): Promise<Map<string, RedisCommandDoc>> {
  if (!connectionId) return Promise.resolve(staticDocsMap);
  const existing = docsCacheByConnection.get(connectionId);
  if (existing) return existing;

  const promise = (async () => {
    try {
      const { extensionInvoke } = await import('@host/renderer/ipc');
      const docs = await extensionInvoke('redis:command-docs', { connectionId });
      if (Array.isArray(docs) && docs.length > 0) {
        return mergeCommandDocs(docs, STATIC_REDIS_COMMAND_DOCS);
      }
      return staticDocsMap;
    } catch {
      return staticDocsMap;
    }
  })();

  docsCacheByConnection.set(connectionId, promise);
  return promise;
}

function formatCommandMarkdown(doc: RedisCommandDoc): string {
  const parts = doc.name.split(' ');
  const isDestructive = requiresRedisConfirmation(parts);
  const bt = String.fromCharCode(96);
  const lines: string[] = [`### ${bt}${doc.syntax}${bt}`];
  const meta: string[] = [];
  if (doc.group) meta.push(`Group: **${doc.group}**`);
  if (doc.since) meta.push(`Since: ${doc.since}`);
  if (doc.complexity) meta.push(`Complexity: ${bt}${doc.complexity}${bt}`);
  if (meta.length > 0) lines.push(meta.join(' · '));
  if (doc.summary) lines.push(doc.summary);
  if (isDestructive) {
    lines.push('**Caution:** this command requires confirmation before running.');
  }
  return lines.join(String.fromCharCode(10, 10));
}

function splitLineTokensBeforeCursor(linePrefix: string): string[] {
  const trimmed = linePrefix.trimStart();
  if (!trimmed || trimmed.startsWith('#')) return [];
  return trimmed.split(/\s+/).filter(Boolean);
}

/** Creates Monaco completion and hover providers for the `redis` query mode. */
export function createRedisCompletionProviders(ctx: QueryModeCompletionContext): {
  completionProvider: monaco.languages.CompletionItemProvider;
  hoverProvider: monaco.languages.HoverProvider;
} {
  const { monaco: m, connectionId } = ctx;

  // Kick off one background fetch per connection so the first autocomplete is already warm.
  void loadRedisCommandDocs(connectionId);

  const completionProvider: monaco.languages.CompletionItemProvider = {
    triggerCharacters: [' ', '.'],
    provideCompletionItems: async (model, position) => {
      const docsMap = await loadRedisCommandDocs(connectionId);
      const lineContent = model.getLineContent(position.lineNumber);
      const linePrefix = lineContent.slice(0, position.column - 1);
      if (linePrefix.trimStart().startsWith('#')) {
        return { suggestions: [] };
      }

      const word = model.getWordUntilPosition(position);
      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn
      };

      const endsWithSpace = /\s$/.test(linePrefix);
      const tokens = splitLineTokensBeforeCursor(linePrefix);

      // Case 1: completing a subcommand after a container command (e.g. `CONFIG ` or `CONFIG g`).
      const containerCandidate =
        (endsWithSpace && tokens.length === 1) || (!endsWithSpace && tokens.length === 2)
          ? tokens[0].toUpperCase()
          : null;

      if (containerCandidate && REDIS_CONTAINER_COMMANDS.has(containerCandidate)) {
        const prefix = `${containerCandidate} `;
        const suggestions: monaco.languages.CompletionItem[] = [];
        for (const doc of docsMap.values()) {
          if (!doc.name.startsWith(prefix)) continue;
          const sub = doc.name.slice(prefix.length);
          if (!sub || sub.includes(' ')) continue;
          suggestions.push({
            label: sub,
            kind: m.languages.CompletionItemKind.Method,
            insertText: sub,
            detail: doc.syntax,
            documentation: { value: formatCommandMarkdown(doc) },
            range
          });
        }
        return { suggestions };
      }

      // Case 2: completing a top-level command at the start of a line.
      if (tokens.length === 0 || (!endsWithSpace && tokens.length === 1)) {
        const seenTop = new Set<string>();
        const suggestions: monaco.languages.CompletionItem[] = [];
        for (const doc of docsMap.values()) {
          if (doc.name.includes(' ')) {
            const container = doc.name.split(' ')[0];
            if (!seenTop.has(container) && !docsMap.has(container)) {
              seenTop.add(container);
              suggestions.push({
                label: container,
                kind: m.languages.CompletionItemKind.Module,
                insertText: container,
                detail: `${container} <subcommand>`,
                documentation: `Redis ${container} container command`,
                range
              });
            }
            continue;
          }
          seenTop.add(doc.name);
          suggestions.push({
            label: doc.name,
            kind: m.languages.CompletionItemKind.Keyword,
            insertText: doc.name,
            detail: doc.syntax,
            documentation: { value: formatCommandMarkdown(doc) },
            range
          });
        }
        return { suggestions };
      }

      return { suggestions: [] };
    }
  };

  const hoverProvider: monaco.languages.HoverProvider = {
    provideHover: async (model, position) => {
      const lineContent = model.getLineContent(position.lineNumber);
      const trimmed = lineContent.trimStart();
      if (!trimmed || trimmed.startsWith('#')) return null;

      const word = model.getWordAtPosition(position);
      if (!word) return null;

      const docsMap = await loadRedisCommandDocs(connectionId);
      const tokens = trimmed.split(/\s+/).filter(Boolean);
      const first = tokens[0]?.toUpperCase() ?? '';
      const second = tokens[1]?.toUpperCase();

      // Hovering either the container or the subcommand in `CONFIG GET` shows the subcommand's doc.
      if (first && second && REDIS_CONTAINER_COMMANDS.has(first)) {
        const subKey = `${first} ${second}`;
        const hoveredUpper = word.word.toUpperCase();
        if (hoveredUpper === second || hoveredUpper === first) {
          const subDoc = docsMap.get(subKey);
          if (subDoc) {
            return {
              range: {
                startLineNumber: position.lineNumber,
                endLineNumber: position.lineNumber,
                startColumn: word.startColumn,
                endColumn: word.endColumn
              },
              contents: [{ value: formatCommandMarkdown(subDoc) }]
            };
          }
        }
      }

      // Hovering a top-level command (including dotted module commands like JSON.GET).
      const hoveredToken = tokens.find(t => {
        const idx = lineContent.indexOf(t);
        return idx !== -1 && position.column - 1 >= idx && position.column - 1 <= idx + t.length;
      });
      const lookup = (hoveredToken ?? word.word).toUpperCase();
      const doc = docsMap.get(lookup);
      if (!doc) return null;

      return {
        range: {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn
        },
        contents: [{ value: formatCommandMarkdown(doc) }]
      };
    }
  };

  return { completionProvider, hoverProvider };
}
