// ──────────────────────────────────────────────
// ElasticsearchAdapter — Triggers (unsupported; Elasticsearch has no TRIGGER feature).
// List-shaped methods return an empty result, everything else throws — see
// ElasticsearchAdapter.event.ts for the same pattern applied to scheduled events.
// ──────────────────────────────────────────────

import type { TriggerInfo, TriggerDefinition } from '@shared/types/query.types';

export interface ElasticsearchAdapterTriggerMixin {
  getTriggers(database: string, schema?: string): Promise<TriggerInfo[]>;
  getTrigger(database: string, triggerName: string, schema?: string): Promise<TriggerDefinition>;
  createTrigger(database: string, definition: TriggerDefinition, schema?: string): Promise<void>;
  dropTrigger(database: string, triggerName: string, schema?: string): Promise<void>;
  updateTrigger(
    database: string,
    oldName: string,
    definition: TriggerDefinition,
    schema?: string
  ): Promise<void>;
}

export const elasticsearchAdapterTriggerMixin: ElasticsearchAdapterTriggerMixin = {
  async getTriggers(_database: string, _schema?: string): Promise<TriggerInfo[]> {
    return [];
  },

  async getTrigger(
    _database: string,
    _triggerName: string,
    _schema?: string
  ): Promise<TriggerDefinition> {
    throw new Error('Elasticsearch does not support triggers.');
  },

  async createTrigger(
    _database: string,
    _definition: TriggerDefinition,
    _schema?: string
  ): Promise<void> {
    throw new Error('Elasticsearch does not support triggers.');
  },

  async dropTrigger(_database: string, _triggerName: string, _schema?: string): Promise<void> {
    throw new Error('Elasticsearch does not support triggers.');
  },

  async updateTrigger(
    _database: string,
    _oldName: string,
    _definition: TriggerDefinition,
    _schema?: string
  ): Promise<void> {
    throw new Error('Elasticsearch does not support triggers.');
  }
};
