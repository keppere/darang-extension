// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import * as monaco from 'monaco-editor';
import type { TableSchema } from '@host/renderer/sqlCompletion';

import {
  extractEsqlSourceIndex,
  createEsqlCompletionProvider,
  createEsqlHoverProvider
} from './esqlCompletion';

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
      },
      {
        name: 'order_date',
        type: 'date',
        nullable: false,
        isPrimaryKey: false,
        isAutoIncrement: false
      }
    ]
  },
  {
    table: {
      name: 'customers_alias',
      type: 'view',
      rowCount: 1200,
      comment: 'Customers view'
    },
    columns: [
      {
        name: 'customer_id',
        type: 'keyword',
        nullable: false,
        isPrimaryKey: true,
        isAutoIncrement: false
      },
      {
        name: 'email',
        type: 'keyword',
        nullable: false,
        isPrimaryKey: false,
        isAutoIncrement: false
      }
    ]
  }
];

describe('esqlCompletion', () => {
  describe('extractEsqlSourceIndex', () => {
    it('extracts unquoted index name after FROM', () => {
      expect(extractEsqlSourceIndex('FROM sample_data | LIMIT 10')).toBe('sample_data');
      expect(extractEsqlSourceIndex('from kibana_sample_ecommerce | where total > 50')).toBe(
        'kibana_sample_ecommerce'
      );
    });

    it('extracts double-quoted index name after FROM', () => {
      expect(extractEsqlSourceIndex('FROM "my-index-2024" | LIMIT 10')).toBe('my-index-2024');
    });

    it('extracts index with wildcard pattern', () => {
      expect(extractEsqlSourceIndex('FROM logs-* | STATS count = COUNT()')).toBe('logs-*');
    });

    it('handles multiline queries with comments', () => {
      const query = `
        // Initial setup comment
        FROM ecommerce_orders
        | WHERE order_date >= NOW() - 7 days
        | STATS count = COUNT() BY status
      `;
      expect(extractEsqlSourceIndex(query)).toBe('ecommerce_orders');
    });

    it('returns null when cursor is before FROM index', () => {
      expect(extractEsqlSourceIndex('SHOW INFO')).toBeNull();
    });

    it('extracts index before cursor position', () => {
      expect(extractEsqlSourceIndex('FROM active_orders | WHERE price > 100', 25)).toBe(
        'active_orders'
      );
    });

    it('ignores subsequent FROM keywords inside strings or identifiers', () => {
      expect(
        extractEsqlSourceIndex('FROM "orders_from_january" | WHERE status == "from_cache"')
      ).toBe('orders_from_january');
    });

    it('returns null when no FROM clause exists', () => {
      expect(extractEsqlSourceIndex('ROW a = 1, b = 2')).toBeNull();
    });
  });

  describe('createEsqlCompletionProvider', () => {
    const provider = createEsqlCompletionProvider(
      () => mockSchemas,
      'test-conn',
      'test-cluster',
      monaco,
      vi.fn(async () => {})
    );

    it('suggests indices after FROM keyword', async () => {
      const model = createMockModel('FROM ');
      const res = await provider.provideCompletionItems(
        model,
        createPosition(1, 6),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('ecommerce_orders');
      expect(labels).toContain('customers_alias');
    });

    it('suggests ES|QL commands after pipe character', async () => {
      const model = createMockModel('FROM ecommerce_orders | ');
      const res = await provider.provideCompletionItems(
        model,
        createPosition(1, 25),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('WHERE');
      expect(labels).toContain('EVAL');
      expect(labels).toContain('STATS');
      expect(labels).toContain('SORT');
      expect(labels).toContain('LIMIT');
      expect(labels).toContain('KEEP');
      expect(labels).toContain('DROP');
      expect(labels).toContain('RENAME');
    });

    it('suggests target index columns inside WHERE clause', async () => {
      const model = createMockModel('FROM ecommerce_orders | WHERE ');
      const res = await provider.provideCompletionItems(
        model,
        createPosition(1, 31),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('total_amount');
      expect(labels).toContain('customer_name');
      expect(labels).toContain('order_id');
      expect(labels).toContain('order_date');
    });

    it('suggests aggregation functions inside STATS', async () => {
      const model = createMockModel('FROM ecommerce_orders | STATS ');
      const res = await provider.provideCompletionItems(
        model,
        createPosition(1, 31),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('COUNT');
      expect(labels).toContain('AVG');
      expect(labels).toContain('SUM');
      expect(labels).toContain('BY');
    });

    it('suggests grouping columns after BY in STATS', async () => {
      const model = createMockModel('FROM ecommerce_orders | STATS c = COUNT() BY ');
      const res = await provider.provideCompletionItems(
        model,
        createPosition(1, 46),
        invokeContext,
        mockToken
      );
      const suggestions = (res as monaco.languages.CompletionList)?.suggestions || [];
      const labels = suggestions.map(s => s.label);

      expect(labels).toContain('customer_name');
      expect(labels).toContain('order_id');
    });
  });

  describe('createEsqlHoverProvider', () => {
    const hoverProvider = createEsqlHoverProvider(() => mockSchemas, 'test-conn', 'test-cluster');

    it('returns hover documentation for an index name', async () => {
      const model = createMockModel('FROM ecommerce_orders | LIMIT 10');
      const hover = await hoverProvider.provideHover(model, createPosition(1, 8), mockToken);

      expect(hover).not.toBeNull();
      const content = hover?.contents[0] as { value: string };
      expect(content.value).toContain('ecommerce_orders');
      expect(content.value).toContain('54,000 documents');
    });

    it('returns hover documentation for a column', async () => {
      const model = createMockModel('FROM ecommerce_orders | WHERE total_amount > 10');
      const hover = await hoverProvider.provideHover(model, createPosition(1, 33), mockToken);

      expect(hover).not.toBeNull();
      const content = hover?.contents[0] as { value: string };
      expect(content.value).toContain('total_amount');
      expect(content.value).toContain('Type: `double`');
    });

    it('returns hover documentation for an ES|QL command', async () => {
      const model = createMockModel('FROM ecommerce_orders | STATS avg = AVG(total_amount)');
      const hover = await hoverProvider.provideHover(model, createPosition(1, 26), mockToken);

      expect(hover).not.toBeNull();
      const content = hover?.contents[0] as { value: string };
      expect(content.value).toContain('ES|QL Command: **STATS**');
    });

    it('returns hover documentation for an ES|QL function', async () => {
      const model = createMockModel('FROM ecommerce_orders | STATS avg = AVG(total_amount)');
      const hover = await hoverProvider.provideHover(model, createPosition(1, 38), mockToken);

      expect(hover).not.toBeNull();
      const content = hover?.contents[0] as { value: string };
      expect(content.value).toContain('AVG(field)');
      expect(content.value).toContain('aggregate');
    });
  });
});
