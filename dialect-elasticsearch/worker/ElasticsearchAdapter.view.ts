// ──────────────────────────────────────────────
// ElasticsearchAdapter — Views (unsupported; Elasticsearch has no SQL VIEW feature).
// See ElasticsearchAdapter.event.ts for the same throw-on-everything pattern.
// ──────────────────────────────────────────────

import type { ViewDefinition } from '@shared/types/query.types';

export interface ElasticsearchAdapterViewMixin {
  getView(database: string, viewName: string, schema?: string): Promise<ViewDefinition>;
  createOrReplaceView(database: string, definition: ViewDefinition, schema?: string): Promise<void>;
  dropView(database: string, viewName: string, schema?: string): Promise<void>;
}

export const elasticsearchAdapterViewMixin: ElasticsearchAdapterViewMixin = {
  async getView(_database: string, _viewName: string, _schema?: string): Promise<ViewDefinition> {
    throw new Error('Elasticsearch does not support views.');
  },

  async createOrReplaceView(
    _database: string,
    _definition: ViewDefinition,
    _schema?: string
  ): Promise<void> {
    throw new Error('Elasticsearch does not support views.');
  },

  async dropView(_database: string, _viewName: string, _schema?: string): Promise<void> {
    throw new Error('Elasticsearch does not support views.');
  }
};
