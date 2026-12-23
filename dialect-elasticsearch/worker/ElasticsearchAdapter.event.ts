// ──────────────────────────────────────────────
// ElasticsearchAdapter — Scheduled events (unsupported; Elasticsearch has no EVENT feature).
// Mirrors D1Adapter.event.ts's pattern for a dialect with no analog to this DatabaseAdapter
// method group: list-shaped methods return an empty result, everything else throws.
// ──────────────────────────────────────────────

import type { EventInfo, EventDefinition } from '@shared/types/query.types';

export interface ElasticsearchAdapterEventMixin {
  getEvents(database: string): Promise<EventInfo[]>;
  getEvent(database: string, eventName: string): Promise<EventDefinition>;
  createEvent(database: string, definition: EventDefinition): Promise<void>;
  dropEvent(database: string, eventName: string): Promise<void>;
}

export const elasticsearchAdapterEventMixin: ElasticsearchAdapterEventMixin = {
  async getEvents(_database: string): Promise<EventInfo[]> {
    return [];
  },

  async getEvent(_database: string, _eventName: string): Promise<EventDefinition> {
    throw new Error('Elasticsearch does not support scheduled events.');
  },

  async createEvent(_database: string, _definition: EventDefinition): Promise<void> {
    throw new Error('Elasticsearch does not support scheduled events.');
  },

  async dropEvent(_database: string, _eventName: string): Promise<void> {
    throw new Error('Elasticsearch does not support scheduled events.');
  }
};
