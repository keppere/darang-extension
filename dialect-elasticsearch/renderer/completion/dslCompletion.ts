// ──────────────────────────────────────────────
// completion/dslCompletion.ts — Query DSL (Kibana DevTools style)
// Monaco completion and hover providers.
// ──────────────────────────────────────────────

import type * as monaco from 'monaco-editor';
import type { TableSchema } from '@host/renderer/sqlCompletion';
import {
  DSL_HTTP_METHODS,
  DSL_CLUSTER_ENDPOINTS,
  DSL_INDEX_ENDPOINTS,
  DSL_TOP_LEVEL_CLAUSES,
  DSL_QUERY_CLAUSES,
  DSL_AGGREGATION_TYPES
} from '../keywords/dsl';
import { getDslBlockAtLine } from '../dslConsole';
import { buildColumnDoc } from '@host/renderer/sqlCompletion';
import type { QueryModeCompletionContext } from '@host/renderer/dialects';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('dsl-completion');

/**
 * Extract target index from a DSL request line or block text like:
 * `GET /ecommerce_catalog/_search` -> `ecommerce_catalog`
 * `POST /my-index/_doc` -> `my-index`
 * If path starts with `_` (e.g. `/_cat/indices`, `/_search`), returns null.
 */
export function extractDslTargetIndex(blockOrRequestLine: string | undefined): string | null {
  if (!blockOrRequestLine) return null;
  const lines = blockOrRequestLine.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    const match = trimmed.match(/^(?:GET|POST|PUT|DELETE|HEAD)\s+\/?([a-zA-Z0-9_*.-]+)/i);
    if (match) {
      const candidate = match[1];
      if (candidate.startsWith('_')) return null;
      return candidate;
    }
  }
  return null;
}

export function createDslCompletionProvider(
  getSchema: () => TableSchema[],
  connectionId: string,
  database: string,
  monacoApi: typeof monaco,
  loadColumns: QueryModeCompletionContext['loadColumns']
): monaco.languages.CompletionItemProvider {
  return {
    triggerCharacters: ['/', '"', '{', ':', ' ', '\n'],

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

      // Determine the DSL block at the cursor line
      const currentBlock = getDslBlockAtLine(fullText, position.lineNumber);
      const isRequestLine =
        !currentBlock ||
        currentBlock.startLine === undefined ||
        position.lineNumber === currentBlock.startLine ||
        !currentBlock.text.includes('{') ||
        /^(?:GET|POST|PUT|DELETE|HEAD)\b/i.test(lineText.trim());

      // ── Context A: Request Line Completion ──────────────────────────────────
      if (isRequestLine) {
        const trimmedBefore = textBeforeCursor.trimStart();
        const hasMethod = /^(?:GET|POST|PUT|DELETE|HEAD)\b/i.test(trimmedBefore);

        // 1. If at start of line or typing method: suggest HTTP methods
        if (!hasMethod && (position.column <= 6 || !trimmedBefore.includes(' '))) {
          for (const method of DSL_HTTP_METHODS) {
            items.push({
              label: method,
              kind: monacoApi.languages.CompletionItemKind.Keyword,
              detail: `HTTP Method · ${method}`,
              documentation: `${method} request.`,
              insertText: `${method} `,
              range,
              sortText: '0' + method
            });
          }
          return { suggestions: items };
        }

        // 2. If after method (e.g. `GET ` or `POST /`):
        const afterMethod = trimmedBefore.replace(/^(?:GET|POST|PUT|DELETE|HEAD)\s+/i, '');
        const hasSlash = afterMethod.startsWith('/');
        const cleanPath = hasSlash ? afterMethod.substring(1) : afterMethod;

        // Sub-case A1: Cursor is after an index name with slash: e.g. `GET /my_index/`
        const indexEndpointMatch = cleanPath.match(/^([a-zA-Z0-9_*.-]+)\/(.*)$/);
        if (indexEndpointMatch && !indexEndpointMatch[1].startsWith('_')) {
          for (const ep of DSL_INDEX_ENDPOINTS) {
            items.push({
              label: ep.path,
              kind: monacoApi.languages.CompletionItemKind.Method,
              detail: `Index Endpoint · ${ep.path}`,
              documentation: ep.doc,
              insertText: ep.path,
              range,
              sortText: '0' + ep.path
            });
          }
          return { suggestions: items };
        }

        // Sub-case A2: Suggest cluster endpoints and indices
        // Prefix with '/' if user hasn't typed it yet
        const prefix = hasSlash ? '' : '/';

        // Cluster & cat endpoints
        for (const ep of DSL_CLUSTER_ENDPOINTS) {
          items.push({
            label: ep.path,
            kind: monacoApi.languages.CompletionItemKind.Module,
            detail: `Cluster Endpoint · ${ep.path}`,
            documentation: ep.doc,
            insertText: `${prefix}${ep.path}`,
            range,
            sortText: '1' + ep.path
          });
        }

        // Index search and doc endpoints
        for (const s of allSchemas) {
          const isView = s.table.type === 'view';
          const typeLabel = isView ? 'Alias / Data Stream' : 'Index';

          // Index search endpoint
          items.push({
            label: `${s.table.name}/_search`,
            kind: monacoApi.languages.CompletionItemKind.Class,
            detail: `${typeLabel} · Search`,
            documentation: `Search documents in ${s.table.name} index.`,
            insertText: `${prefix}${s.table.name}/_search`,
            range,
            sortText: '0' + s.table.name + '_search'
          });

          // Index root endpoint
          items.push({
            label: s.table.name,
            kind: monacoApi.languages.CompletionItemKind.Class,
            detail: `${typeLabel} · ${s.table.rowCount != null ? s.table.rowCount.toLocaleString() + ' docs' : ''}`,
            documentation: s.table.comment || undefined,
            insertText: `${prefix}${s.table.name}`,
            range,
            sortText: '2' + s.table.name
          });
        }

        return { suggestions: items };
      }

      // ── Context B: Inside JSON Request Body ────────────────────────────────
      // Extract target index from current block's request line or text
      const targetIndexName = currentBlock ? extractDslTargetIndex(currentBlock.text) : null;

      let targetSchema = targetIndexName
        ? allSchemas.find(s => s.table.name.toLowerCase() === targetIndexName.toLowerCase())
        : null;

      // On-demand column loading if index schema is known but columns aren't fetched yet
      if (targetSchema && targetSchema.columns.length === 0) {
        try {
          await loadColumns(connectionId, database, targetSchema.table.name);
          const fresh = getSchema();
          targetSchema =
            fresh.find(s => s.table.name.toLowerCase() === targetIndexName!.toLowerCase()) ??
            targetSchema;
        } catch (err) {
          log.error('Failed to load columns on demand', err);
        }
      }

      // Inspect block text up to current cursor position
      const blockTextBeforeCursor = currentBlock
        ? fullText.substring(
            model.getOffsetAt({ lineNumber: currentBlock.startLine ?? 1, column: 1 }),
            model.getOffsetAt(position)
          )
        : textBeforeCursor;

      const hasPrecedingQuote = textBeforeCursor.trimEnd().endsWith('"');

      // Helper to add field/column suggestions
      const addFieldSuggestions = (priority = '0') => {
        const schemasToWalk = targetSchema ? [targetSchema] : allSchemas;
        const seen = new Set<string>();

        for (const schema of schemasToWalk) {
          for (const col of schema.columns) {
            if (seen.has(col.name)) continue;
            seen.add(col.name);

            const insertText = hasPrecedingQuote ? `${col.name}` : `"${col.name}"`;

            items.push({
              label: col.name,
              kind: monacoApi.languages.CompletionItemKind.Field,
              detail: `${col.name} · ${col.type}`,
              documentation: buildColumnDoc(col, schema.table.name),
              insertText,
              range,
              sortText: (col.isPrimaryKey ? '0' : priority) + col.name
            });
          }
        }
      };

      // Helper to add query clauses
      const addQueryClauseSuggestions = (priority = '1') => {
        for (const q of DSL_QUERY_CLAUSES) {
          const insertText = hasPrecedingQuote ? q.snippet.replace(/^"/, '') : q.snippet;

          items.push({
            label: q.name,
            kind: monacoApi.languages.CompletionItemKind.Property,
            detail: `Query · ${q.detail}`,
            documentation: q.doc,
            insertText,
            insertTextRules: monacoApi.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: priority + q.name
          });
        }
      };

      // Helper to add aggregation types
      const addAggSuggestions = (priority = '1') => {
        for (const a of DSL_AGGREGATION_TYPES) {
          const insertText = hasPrecedingQuote ? a.snippet.replace(/^"/, '') : a.snippet;

          items.push({
            label: a.name,
            kind: monacoApi.languages.CompletionItemKind.Function,
            detail: `Aggregation · ${a.detail}`,
            documentation: a.doc,
            insertText,
            insertTextRules: monacoApi.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: priority + a.name
          });
        }
      };

      // Helper to add top-level search clauses
      const addTopLevelSuggestions = (priority = '2') => {
        for (const c of DSL_TOP_LEVEL_CLAUSES) {
          const insertText = hasPrecedingQuote ? c.snippet.replace(/^"/, '') : c.snippet;

          items.push({
            label: c.name,
            kind: monacoApi.languages.CompletionItemKind.Property,
            detail: `Search Clause · ${c.detail}`,
            documentation: c.doc,
            insertText,
            insertTextRules: monacoApi.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: priority + c.name
          });
        }
      };

      // Context detection inside JSON:
      // Check 1: Inside leaf query field positions, e.g. "match": { "...", "term": { "..."
      const isFieldMatch =
        /(?:"match"|"term"|"terms"|"range"|"wildcard"|"prefix"|"fuzzy"|"regexp"|"match_phrase")\s*:\s*\{\s*"?[a-zA-Z0-9_]*$/i.test(
          blockTextBeforeCursor
        ) ||
        /(?:"field")\s*:\s*"?[a-zA-Z0-9_]*$/i.test(blockTextBeforeCursor) ||
        /(?:"fields"|"_source")\s*:\s*\[[^\]]*"?[a-zA-Z0-9_]*$/i.test(blockTextBeforeCursor) ||
        /(?:"sort")\s*:\s*\[[^\]]*\{?\s*"?[a-zA-Z0-9_]*$/i.test(blockTextBeforeCursor);

      if (isFieldMatch) {
        addFieldSuggestions('0');
        return { suggestions: items };
      }

      // Check 2: Inside query blocks (inside "query": { ..., "must": [ ..., "should": [ ...)
      const isQueryContext =
        /(?:"query"|"must"|"should"|"must_not"|"filter")\s*:\s*(?:\[|\{)\s*\{?\s*"?[a-zA-Z0-9_]*$/i.test(
          blockTextBeforeCursor
        );

      if (isQueryContext) {
        addQueryClauseSuggestions('0');
        addFieldSuggestions('1');
        return { suggestions: items };
      }

      // Check 3: Inside aggregations
      const isAggContext = /(?:"aggs"|"aggregations")\s*:\s*\{[^}]*\{\s*"?[a-zA-Z0-9_]*$/i.test(
        blockTextBeforeCursor
      );

      if (isAggContext) {
        addAggSuggestions('0');
        addFieldSuggestions('1');
        return { suggestions: items };
      }

      // Check 4: General JSON body fallback
      addTopLevelSuggestions('0');
      addQueryClauseSuggestions('1');
      addAggSuggestions('2');
      addFieldSuggestions('3');

      return { suggestions: items };
    }
  };
}

export function createDslHoverProvider(
  getSchema: () => TableSchema[],
  _connectionId: string,
  _database: string
): monaco.languages.HoverProvider {
  return {
    provideHover(model, position) {
      const word = model.getWordAtPosition(position);
      if (!word) return null;

      const fullText = model.getValue();
      const lineText = model.getLineContent(position.lineNumber);
      const allSchemas = getSchema();
      const currentBlock = getDslBlockAtLine(fullText, position.lineNumber);
      const isRequestLine =
        !currentBlock ||
        currentBlock.startLine === undefined ||
        position.lineNumber === currentBlock.startLine ||
        !currentBlock.text.includes('{') ||
        /^(?:GET|POST|PUT|DELETE|HEAD)\b/i.test(lineText.trim());

      const range: monaco.IRange = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn
      };

      const wordLower = word.word.toLowerCase();
      const wordClean = wordLower.replace(/^_+/, '');

      // ── Request Line Hovers ───────────────────────────────────────────────
      if (isRequestLine) {
        // Check cluster or index endpoints
        const allEndpoints = [...DSL_CLUSTER_ENDPOINTS, ...DSL_INDEX_ENDPOINTS];
        const matchedEndpoint = allEndpoints.find(
          ep =>
            ep.path.toLowerCase() === wordLower ||
            ep.path.toLowerCase() === `_${wordLower}` ||
            ep.path.toLowerCase().includes(wordLower)
        );
        if (matchedEndpoint) {
          return {
            range,
            contents: [
              {
                value: `### **${matchedEndpoint.path}**\n\n*Methods: ${matchedEndpoint.methods.join(', ')}*\n\n${matchedEndpoint.doc}`
              }
            ]
          };
        }

        // Check index name
        const matchedIndex = allSchemas.find(s => s.table.name.toLowerCase() === wordLower);
        if (matchedIndex) {
          const isView = matchedIndex.table.type === 'view';
          const docCount =
            matchedIndex.table.rowCount != null
              ? matchedIndex.table.rowCount.toLocaleString() + ' documents'
              : 'Unreported doc count';
          return {
            range,
            contents: [
              {
                value: `### **${matchedIndex.table.name}**\n\n*${isView ? 'Alias / Data Stream' : 'Index'}*\n\n${docCount} · ${matchedIndex.columns.length} mapped fields`
              }
            ]
          };
        }
      }

      // ── JSON Body Hovers ──────────────────────────────────────────────────
      const targetIndexName = currentBlock ? extractDslTargetIndex(currentBlock.text) : null;
      const targetSchema = targetIndexName
        ? allSchemas.find(s => s.table.name.toLowerCase() === targetIndexName.toLowerCase())
        : null;

      // 1. Check top-level clauses
      const matchedTopLevel = DSL_TOP_LEVEL_CLAUSES.find(
        c => c.name.toLowerCase() === wordLower || c.name.toLowerCase() === wordClean
      );
      if (matchedTopLevel) {
        return {
          range,
          contents: [
            {
              value: `### Search Clause: **${matchedTopLevel.name}**\n\n*${matchedTopLevel.detail}*\n\n${matchedTopLevel.doc}`
            }
          ]
        };
      }

      // 2. Check query clauses
      const matchedQuery = DSL_QUERY_CLAUSES.find(q => q.name.toLowerCase() === wordLower);
      if (matchedQuery) {
        return {
          range,
          contents: [
            {
              value: `### Query: **${matchedQuery.name}**\n\n*${matchedQuery.detail}*\n\n${matchedQuery.doc}`
            }
          ]
        };
      }

      // 3. Check aggregations
      const matchedAgg = DSL_AGGREGATION_TYPES.find(a => a.name.toLowerCase() === wordLower);
      if (matchedAgg) {
        return {
          range,
          contents: [
            {
              value: `### Aggregation: **${matchedAgg.name}**\n\n*${matchedAgg.detail}*\n\n${matchedAgg.doc}`
            }
          ]
        };
      }

      // 4. Check fields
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

      return null;
    }
  };
}
