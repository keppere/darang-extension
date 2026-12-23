// ──────────────────────────────────────────────
// SQLiteAdapter — Scheduled events (unsupported; SQLite has no native EVENT feature).
// ──────────────────────────────────────────────

import type { EventInfo, EventDefinition } from '@shared/types/query.types';

export interface SQLiteAdapterEventMixin {
  getEvents(database: string): Promise<EventInfo[]>;
  getEvent(database: string, eventName: string): Promise<EventDefinition>;
  createEvent(database: string, definition: EventDefinition): Promise<void>;
  dropEvent(database: string, eventName: string): Promise<void>;
}

export const sqliteAdapterEventMixin: SQLiteAdapterEventMixin = {
  async getEvents(_database: string): Promise<EventInfo[]> {
    return [];
  },

  async getEvent(_database: string, _eventName: string): Promise<EventDefinition> {
    throw new Error('SQLite does not support scheduled events.');
  },

  async createEvent(_database: string, _definition: EventDefinition): Promise<void> {
    throw new Error('SQLite does not support scheduled events.');
  },

  async dropEvent(_database: string, _eventName: string): Promise<void> {
    throw new Error('SQLite does not support scheduled events.');
  }
};
