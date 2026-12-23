// ──────────────────────────────────────────────
// completion/esqlCompletion.ts — ES|QL (piped query language)
// Monaco completion and hover providers.
// ──────────────────────────────────────────────

import type * as monaco from 'monaco-editor';
import type { TableSchema } from '@host/renderer/sqlCompletion';
import { ESQL_COMMANDS, ESQL_KEYWORDS, ESQL_FUNCTIONS } from '../keywords/esql';
import { formatFunctionSignature, buildFunctionSnippet } from '@host/renderer/sqlKeywords';
import { buildColumnDoc } from '@host/renderer/sqlCompletion';
import type { QueryModeCompletionContext } from '@host/renderer/dialects';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('esql-completion');

/** Extract the source index/alias from the query text: FROM <index> */
export function extractEsqlSourceIndex(queryText: string, cursorOffset?: number): string | null {
  const text = cursorOffset !== undefined ? queryText.slice(0, cursorOffset) : queryText;
  const stripped = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, ' ');
  const match = stripped.match(/\bFROM\s+(?:"([^"]+)"|'([^']+)'|`([^`]+)`|([a-zA-Z0-9_*.-]+))/i);
  return match ? (match[1] ?? match[2] ?? match[3] ?? match[4] ?? null) : null;
}

export function createEsqlCompletionProvider(
  getSchema: () => TableSchema[],
  connectionId: string,
  database: string,
  monacoApi: typeof monaco,
  loadColumns: QueryModeCompletionContext['loadColumns']
): monaco.languages.CompletionItemProvider {
  return {
    triggerCharacters: ['|', '.', ' ', '(', ',', '"', "'", '`'],

    async provideCompletionItems(model, position, _context) {
      const lineText = model.getLineContent(position.lineNumber);
      const textBeforeCursor = lineText.substring(0, position.column - 1);
      const word = model.getWordUntilPosition(position);
      const fullText = model.getValue();
      const allSchemas = getSchema();

      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn
      };

      const items: monaco.languages.CompletionItem[] = [];

      // 1. Resolve source index
      const offset =
        typeof model.getOffsetAt === 'function' ? model.getOffsetAt(position) : undefined;
      const sourceIndexName =
        extractEsqlSourceIndex(fullText, offset) ?? extractEsqlSourceIndex(fullText);
      let targetSchema = sourceIndexName
        ? allSchemas.find(s => s.table.name.toLowerCase() === sourceIndexName.toLowerCase())
        : null;

      // On-demand column loading if index schema is known but columns aren't fetched yet
      if (targetSchema && targetSchema.columns.length === 0) {
        try {
          await loadColumns(connectionId, database, targetSchema.table.name);
          const fresh = getSchema();
          targetSchema =
            fresh.find(s => s.table.name.toLowerCase() === sourceIndexName!.toLowerCase()) ??
            targetSchema;
        } catch (err) {
          log.error('Failed to load columns on demand', err);
        }
      }

      // Check context before current word
      const textBeforeWord = textBeforeCursor.substring(
        0,
        Math.max(0, textBeforeCursor.length - word.word.length)
      );

      // ── Context A: After FROM ─────────────────────────────────────────────
      // Suggest indices / aliases / data streams
      if (/(?:^|\s)FROM\s*$/i.test(textBeforeWord)) {
        for (const s of allSchemas) {
          const isView = s.table.type === 'view';
          items.push({
            label: s.table.name,
            kind: isView
              ? monacoApi.languages.CompletionItemKind.Interface
              : monacoApi.languages.CompletionItemKind.Class,
            detail: isView
              ? 'ALIAS / DATA STREAM'
              : `INDEX  ${s.table.rowCount != null ? s.table.rowCount.toLocaleString() + ' docs' : ''}`,
            documentation: s.table.comment || undefined,
            insertText: s.table.name,
            range,
            sortText: '0' + s.table.name
          });
        }
        return { suggestions: items };
      }

      // ── Context B: After pipe `|` ──────────────────────────────────────────
      // Suggest ES|QL commands (WHERE, EVAL, STATS, SORT, LIMIT, etc.)
      const isPipeTrigger = /\|\s*$/i.test(textBeforeWord);
      if (isPipeTrigger) {
        for (const cmd of ESQL_COMMANDS) {
          items.push({
            label: cmd.name,
            kind: monacoApi.languages.CompletionItemKind.Keyword,
            detail: `ES|QL Command · ${cmd.name}`,
            documentation: cmd.doc,
            insertText: cmd.snippet,
            insertTextRules: monacoApi.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: '0' + cmd.name
          });
        }
        return { suggestions: items };
      }

      // ── Context C: Inside a pipe segment ───────────────────────────────────
      // Determine active command in the current pipe segment
      const pipeSegments = textBeforeCursor.split('|');
      const currentSegment = pipeSegments[pipeSegments.length - 1] || '';
      const segCmdMatch = currentSegment.trim().match(/^([A-Z_]+)/i);
      const activeCmd = segCmdMatch ? segCmdMatch[1].toUpperCase() : '';

      // Helper to add target index columns
      const addColumnSuggestions = (priority = '1') => {
        const schemasToWalk = targetSchema ? [targetSchema] : allSchemas;
        const seen = new Set<string>();

        for (const schema of schemasToWalk) {
          for (const col of schema.columns) {
            if (seen.has(col.name)) continue;
            seen.add(col.name);

            items.push({
              label: col.name,
              kind: monacoApi.languages.CompletionItemKind.Field,
              detail: `${col.name} · ${col.type}`,
              documentation: buildColumnDoc(col, schema.table.name),
              insertText: col.name,
              range,
              sortText: (col.isPrimaryKey ? '0' : priority) + col.name
            });
          }
        }
      };

      // Helper to add ES|QL functions
      const addFunctionSuggestions = (categoryFilter?: string, priority = '2') => {
        for (const def of ESQL_FUNCTIONS) {
          if (categoryFilter && def.category !== categoryFilter) continue;
          items.push({
            label: def.name,
            kind: monacoApi.languages.CompletionItemKind.Function,
            detail: formatFunctionSignature(def),
            documentation: def.doc,
            insertText: buildFunctionSnippet(def),
            insertTextRules: monacoApi.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: priority + def.name
          });
        }
      };

      // Helper to add ES|QL commands
      const addCommandSuggestions = (priority = '3') => {
        for (const cmd of ESQL_COMMANDS) {
          items.push({
            label: cmd.name,
            kind: monacoApi.languages.CompletionItemKind.Keyword,
            detail: `ES|QL Command · ${cmd.name}`,
            documentation: cmd.doc,
            insertText: cmd.snippet,
            insertTextRules: monacoApi.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: priority + cmd.name
          });
        }
      };

      // Sub-case C1: STATS command
      if (activeCmd === 'STATS') {
        const isAfterBy = /\bBY\s*$/i.test(textBeforeWord) || /\bBY\b/i.test(currentSegment);
        if (isAfterBy) {
          // In GROUP BY portion of STATS: suggest columns
          addColumnSuggestions('0');
        } else {
          // In aggregation expressions portion: suggest agg functions (COUNT, AVG, SUM, etc.) + columns
          addFunctionSuggestions('aggregate', '0');
          addColumnSuggestions('1');
          items.push({
            label: 'BY',
            kind: monacoApi.languages.CompletionItemKind.Keyword,
            detail: 'ES|QL Keyword · BY',
            documentation: 'Groups rows for aggregation calculations.',
            insertText: 'BY ${1:field}',
            insertTextRules: monacoApi.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: '0BY'
          });
        }
        return { suggestions: items };
      }

      // Sub-case C2: Filtering / Evaluation / Projection commands
      if (
        ['WHERE', 'EVAL', 'SORT', 'KEEP', 'DROP', 'RENAME'].includes(activeCmd) ||
        textBeforeWord.includes('|')
      ) {
        // Suggest columns as top priority
        addColumnSuggestions('0');
        // Suggest scalar functions
        addFunctionSuggestions(undefined, '1');
        // Suggest commands (with pipe snippet or keyword)
        addCommandSuggestions('2');
        // Suggest auxiliary keywords
        for (const kw of ESQL_KEYWORDS) {
          items.push({
            label: kw,
            kind: monacoApi.languages.CompletionItemKind.Keyword,
            detail: `ES|QL Keyword · ${kw}`,
            insertText: kw,
            range,
            sortText: '3' + kw
          });
        }
        return { suggestions: items };
      }

      // ── Context D: General Fallback ────────────────────────────────────────
      // Offer columns, commands, functions, and keywords
      addColumnSuggestions('0');
      addCommandSuggestions('1');
      addFunctionSuggestions(undefined, '2');
      for (const kw of ESQL_KEYWORDS) {
        items.push({
          label: kw,
          kind: monacoApi.languages.CompletionItemKind.Keyword,
          detail: `ES|QL Keyword · ${kw}`,
          insertText: kw,
          range,
          sortText: '3' + kw
        });
      }

      return { suggestions: items };
    }
  };
}

export function createEsqlHoverProvider(
  getSchema: () => TableSchema[],
  _connectionId: string,
  _database: string
): monaco.languages.HoverProvider {
  return {
    provideHover(model, position) {
      const word = model.getWordAtPosition(position);
      if (!word) return null;

      const fullText = model.getValue();
      const allSchemas = getSchema();
      const offset =
        typeof model.getOffsetAt === 'function' ? model.getOffsetAt(position) : undefined;
      const sourceIndexName =
        extractEsqlSourceIndex(fullText, offset) ?? extractEsqlSourceIndex(fullText);
      const wordLower = word.word.toLowerCase();
      const wordUpper = word.word.toUpperCase();

      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn
      };

      // 1. Check if word is an index name
      const matchedIndex = allSchemas.find(s => s.table.name.toLowerCase() === wordLower);
      if (matchedIndex) {
        const isView = matchedIndex.table.type === 'view';
        const docCount =
          matchedIndex.table.rowCount != null
            ? matchedIndex.table.rowCount.toLocaleString() + ' documents'
            : 'Unreported doc count';
        const colsCount = `${matchedIndex.columns.length} mapped fields`;
        return {
          range,
          contents: [
            {
              value: `### **${matchedIndex.table.name}**\n\n*${isView ? 'Alias / Data Stream' : 'Index'}*\n\n${docCount} · ${colsCount}`
            },
            ...(matchedIndex.table.comment ? [{ value: matchedIndex.table.comment }] : [])
          ]
        };
      }

      // 2. Check if word is a column of the target index (or any loaded index)
      const targetSchema = sourceIndexName
        ? allSchemas.find(s => s.table.name.toLowerCase() === sourceIndexName.toLowerCase())
        : null;
      const schemasToCheck = targetSchema ? [targetSchema] : allSchemas;

      for (const s of schemasToCheck) {
        const matchedCol = s.columns.find(c => c.name.toLowerCase() === wordLower);
        if (matchedCol) {
          return {
            range,
            contents: [{ value: buildColumnDoc(matchedCol, s.table.name) }]
          };
        }
      }

      // 3. Check if word is an ES|QL command
      const matchedCmd = ESQL_COMMANDS.find(c => c.name === wordUpper);
      if (matchedCmd) {
        return {
          range,
          contents: [
            {
              value: `### ES|QL Command: **${matchedCmd.name}**\n\n${matchedCmd.doc}\n\n**Syntax:** \`${matchedCmd.snippet.replace(/\$\{\d+:?([^}]*)\}/g, '$1')}\``
            }
          ]
        };
      }

      // 4. Check if word is an ES|QL function
      const matchedFn = ESQL_FUNCTIONS.find(f => f.name === wordUpper);
      if (matchedFn) {
        return {
          range,
          contents: [
            {
              value: `### **${formatFunctionSignature(matchedFn)}**\n\n*Category: ${matchedFn.category}*\n\n${matchedFn.doc}`
            }
          ]
        };
      }

      return null;
    }
  };
}
