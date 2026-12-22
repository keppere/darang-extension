// ──────────────────────────────────────────────
// PostgreSQLAdapter — Scheduled events (unsupported; PostgreSQL has no native EVENT feature).
// ──────────────────────────────────────────────

import type { EventInfo, EventDefinition } from '@shared/types/query.types';

export interface PostgreSQLAdapterEventMixin {
  getEvents(database: string): Promise<EventInfo[]>;
  getEvent(database: string, eventName: string): Promise<EventDefinition>;
  createEvent(database: string, definition: EventDefinition): Promise<void>;
  dropEvent(database: string, eventName: string): Promise<void>;
  getEventSchedulerStatus(): Promise<'ON' | 'OFF' | 'DISABLED'>;
  setEventSchedulerStatus(status: 'ON' | 'OFF'): Promise<void>;
}

export const postgresqlAdapterEventMixin: PostgreSQLAdapterEventMixin = {
  // PostgreSQL does not support events natively; return empty arrays/stubs
  async getEvents(_database: string): Promise<EventInfo[]> {
    return [];
  },
  async getEvent(_database: string, _eventName: string): Promise<EventDefinition> {
    throw new Error('Events are not supported in PostgreSQL.');
  },
  async createEvent(_database: string, _definition: EventDefinition): Promise<void> {
    throw new Error('Events are not supported in PostgreSQL.');
  },
  async dropEvent(_database: string, _eventName: string): Promise<void> {
    throw new Error('Events are not supported in PostgreSQL.');
  },
  async getEventSchedulerStatus(): Promise<'ON' | 'OFF' | 'DISABLED'> {
    return 'DISABLED';
  },
  async setEventSchedulerStatus(_status: 'ON' | 'OFF'): Promise<void> {
    throw new Error('Events are not supported in PostgreSQL.');
  }
};
