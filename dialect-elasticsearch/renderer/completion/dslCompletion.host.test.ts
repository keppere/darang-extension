// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import * as monaco from 'monaco-editor';
import type { TableSchema } from '@host/renderer/sqlCompletion';

import {
  extractDslTargetIndex,
  createDslCompletionProvider,
  createDslHoverProvider
} from './dslCompletion';

function createPosition(lineNumber: number, column: number): monaco.Position {
  return { lineNumber, column } as unknown as monaco.Position;
}

const invokeContext: monaco.languages.CompletionContext = { triggerKind: 0 };

const mockToken = {
  isCancellationRequested: false,
  onCancellationRequested: vi.fn()
} as unknown as monaco.CancellationToken;

function createMockModel(content: string): monaco.editor.ITextModel {
  const lines = content.split('\n');
  return {
    getValue: () => content,
    getLineContent: (lineNumber: number) => lines[lineNumber - 1] || '',
    getWordUntilPosition: (pos: { lineNumber: number; column: number }) => {
      const line = lines[pos.lineNumber - 1] || '';
      const textBefore = line.substring(0, pos.column - 1);
      const match = textBefore.match(/[a-zA-Z0-9_*.-]+$/);
      const word = match ? match[0] : '';
      return {
        word,
        startColumn: pos.column - word.length,
        endColumn: pos.column
      };
    },
    getWordAtPosition: (pos: { lineNumber: number; column: number }) => {
      const line = lines[pos.lineNumber - 1] || '';
      const regex = /[a-zA-Z0-9_*.-]+/g;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(line)) !== null) {
        const start = match.index + 1;
        const end = start + match[0].length;
        if (pos.column >= start && pos.column <= end) {
          return { word: match[0], startColumn: start, endColumn: end };
        }
      }
      return null;
    },
    getOffsetAt: (pos: { lineNumber: number; column: number }) => {
      let offset = 0;
      for (let i = 0; i < pos.lineNumber - 1; i++) {
        offset += lines[i].length + 1;
      }
      return offset + pos.column - 1;
    }
  } as unknown as monaco.editor.ITextModel;
}

const mockSchemas: TableSchema[] = [
  {
    table: {
      name: 'ecommerce_orders',
      type: 'table',
      rowCount: 54000,
      comment: 'Online orders index'
    },
    columns: [
      {
        name: 'order_id',
        type: 'keyword',
        nullable: false,
        isPrimaryKey: true,
        isAutoIncrement: false
      },
      {
        name: 'customer_name',
        type: 'text',
        nullable: true,
        isPrimaryKey: false,
        isAutoIncrement: false
      },
      {
        name: 'total_amount',
        type: 'double',
        nullable: false,
        isPrimaryKey: false,
        isAutoIncrement: false
      }
    ]
  }
];

describe('dslCompletion', () => {
  describe('extractDslTargetIndex', () => {
    it('extracts index name from request line', () => {
      expect(extractDslTargetIndex('GET /ecommerce_orders/_search')).toBe('ecommerce_orders');
      expect(extractDslTargetIndex('POST ecommerce_orders/_doc')).toBe('ecommerce_orders');
      expect(extractDslTargetIndex('PUT /my-custom-index/_mapping')).toBe('my-custom-index');
    });

    it('returns null for cluster-wide or cat endpoints', () => {
      expect(extractDslTargetIndex('GET /_cat/indices?v')).toBeNull();
      expect(extractDslTargetIndex('GET /_cluster/health')).toBeNull();
      expect(extractDslTargetIndex('GET /_search')).toBeNull();
    });
  });

  describe('createDslCompletionProvider', () => {
    const provider = createDslCompletionProvider(
      () => mockSchemas,
      'test-conn',
      'test-cluster',
      monaco,
      vi.fn(async () => {})
    );

    it('suggests HTTP methods at beginning of empty line', async () => {
      const model = createMockModel('');
      const res = await provider.provideCompletionItems(
        model,
        createPosition(1, 1),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('GET');
      expect(labels).toContain('POST');
      expect(labels).toContain('PUT');
      expect(labels).toContain('DELETE');
      expect(labels).toContain('HEAD');
    });

    it('suggests cluster endpoints and index endpoints after GET /', async () => {
      const model = createMockModel('GET /');
      const res = await provider.provideCompletionItems(
        model,
        createPosition(1, 6),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('_cluster/health');
      expect(labels).toContain('_cat/indices?v');
      expect(labels).toContain('ecommerce_orders/_search');
    });

    it('suggests index endpoints after GET /index_name/', async () => {
      const model = createMockModel('GET /ecommerce_orders/');
      const res = await provider.provideCompletionItems(
        model,
        createPosition(1, 23),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('_search');
      expect(labels).toContain('_count');
      expect(labels).toContain('_mapping');
      expect(labels).toContain('_settings');
      expect(labels).toContain('_stats');
    });

    it('suggests top-level search clauses at root of JSON body', async () => {
      const dslText = 'GET /ecommerce_orders/_search\n{\n  \n}';
      const model = createMockModel(dslText);
      const res = await provider.provideCompletionItems(
        model,
        createPosition(3, 3),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('query');
      expect(labels).toContain('aggs');
      expect(labels).toContain('size');
      expect(labels).toContain('from');
      expect(labels).toContain('sort');
      expect(labels).toContain('_source');
    });

    it('suggests query clauses inside query object', async () => {
      const dslText = 'GET /ecommerce_orders/_search\n{\n  "query": {\n    \n  }\n}';
      const model = createMockModel(dslText);
      const res = await provider.provideCompletionItems(
        model,
        createPosition(4, 5),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('match');
      expect(labels).toContain('term');
      expect(labels).toContain('terms');
      expect(labels).toContain('range');
      expect(labels).toContain('bool');
      expect(labels).toContain('exists');
    });

    it('suggests index fields inside a match query', async () => {
      const dslText =
        'GET /ecommerce_orders/_search\n{\n  "query": {\n    "match": {\n      "\n    }\n  }\n}';
      const model = createMockModel(dslText);
      const res = await provider.provideCompletionItems(
        model,
        createPosition(5, 8),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('total_amount');
      expect(labels).toContain('customer_name');
      expect(labels).toContain('order_id');
    });

    it('suggests aggregation types inside aggs block', async () => {
      const dslText =
        'GET /ecommerce_orders/_search\n{\n  "aggs": {\n    "sales_over_time": {\n      \n    }\n  }\n}';
      const model = createMockModel(dslText);
      const res = await provider.provideCompletionItems(
        model,
        createPosition(5, 7),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('terms');
      expect(labels).toContain('date_histogram');
      expect(labels).toContain('avg');
      expect(labels).toContain('sum');
      expect(labels).toContain('stats');
    });
  });

  describe('createDslHoverProvider', () => {
    const hoverProvider = createDslHoverProvider(() => mockSchemas, 'test-conn', 'test-cluster');

    it('returns hover for cluster endpoints on request line', async () => {
      const model = createMockModel('GET /_cluster/health');
      const hover = await hoverProvider.provideHover(model, createPosition(1, 15), mockToken);

      expect(hover).not.toBeNull();
      const content = hover?.contents[0] as { value: string };
      expect(content.value).toContain('_cluster/health');
    });

    it('returns hover for index name on request line', async () => {
      const model = createMockModel('GET /ecommerce_orders/_search');
      const hover = await hoverProvider.provideHover(model, createPosition(1, 12), mockToken);

      expect(hover).not.toBeNull();
      const content = hover?.contents[0] as { value: string };
      expect(content.value).toContain('ecommerce_orders');
      expect(content.value).toContain('54,000 documents');
    });

    it('returns hover for query clauses inside JSON', async () => {
      const dslText = 'GET /ecommerce_orders/_search\n{\n  "query": {\n    "match": {}\n  }\n}';
      const model = createMockModel(dslText);
      const hover = await hoverProvider.provideHover(model, createPosition(4, 7), mockToken);

      expect(hover).not.toBeNull();
      const content = hover?.contents[0] as { value: string };
      expect(content.value).toContain('Query: **match**');
    });

    it('returns hover for field names inside JSON', async () => {
      const dslText =
        'GET /ecommerce_orders/_search\n{\n  "query": {\n    "match": {\n      "total_amount": 100\n    }\n  }\n}';
      const model = createMockModel(dslText);
      const hover = await hoverProvider.provideHover(model, createPosition(5, 10), mockToken);

      expect(hover).not.toBeNull();
      const content = hover?.contents[0] as { value: string };
      expect(content.value).toContain('total_amount');
      expect(content.value).toContain('Type: `double`');
    });
  });
});
