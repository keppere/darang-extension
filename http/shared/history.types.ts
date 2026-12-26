import type { HttpField, HttpRequestTemplate } from './collection.types';

/** One earlier send as the list shows it. Credentials are masked. */
export interface HttpHistoryRow {
  id: string;
  /** Milliseconds since 1970. */
  sentAt: number;
  environmentId?: string;
  /** The saved collection it was sent from. */
  collectionId?: string;
  requestId?: string;
  name: string;
  method: string;
  /** Where the reply came from, after its redirects. */
  url: string;
  /** Absent when no reply came. */
  status?: number;
  durationMs: number;
  size?: number;
}

export interface HttpHistoryEntry extends HttpHistoryRow {
  template: HttpRequestTemplate;
  /** The values the request had of its own. */
  values?: HttpField[];
  /** The body was too long to keep, or held a credential that could not be masked. */
  isBodyLeftOut: boolean;
}

export interface HttpHistoryFilter {
  collectionId?: string;
  /** In the name, the method or the URL. */
  search?: string;
}
