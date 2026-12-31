// ──────────────────────────────────────────────
// ipc.events.ts — main → renderer push events.
// `IpcChannels` (ipc.types.ts) types what the renderer asks; this types what main pushes unasked. Main sends
// with `sendToWindow` / `broadcast` (electron/ipc/events.ts) and preload listens with its typed `on`, so a
// sender and its listener cannot disagree on a channel's name or payload.
// ──────────────────────────────────────────────

import type { IpcRequest } from './ipc.types';
import type { CloudDocument } from './document.types';
import type {
  AIAppReadRequest,
  AIApprovalRequest,
  AIContextUsage,
  AIPlanUpdate,
  AIPresentRequest,
  AIThinkingStep,
  AppAction,
  ChatScoped
} from './ai.types';
import type { SyncStatus } from './sync.types';
import type { UsageStatus } from './usage.types';
import type {
  ExtensionCrash,
  ExtensionLiveRequest,
  ExtensionProgress
} from '../extension-api/runtimePackages';
import type { BackupCheckEvent, BackupDueEvent, BackupRunSummary } from './backup.types';
import type { JobSettledEvent } from './jobProtocol.types';

/** What the auto-updater reports (`updater:event`), one object per event. */
export type UpdaterEvent =
  | { event: 'checking-for-update'; data?: undefined }
  | { event: 'update-available'; data: { version: string; releaseDate: string; note: string } }
  | { event: 'update-not-available'; data: { version: string } }
  | {
      event: 'download-progress';
      data: { percent: number; bytesPerSecond: number; transferred: number; total: number };
    }
  | { event: 'update-downloaded'; data: { version: string } }
  | { event: 'error'; data: string };

/** The tokens of a `darang://auth` deep link this app asked for. */
export interface AuthTokenReceived {
  token: string;
  refresh: string | null;
}

/** Main created a conflict copy because a local conflict-aware document diverged from the cloud copy. */
export interface DocumentConflictEvent {
  documentId: string;
  conflictCopyId: string;
  type: CloudDocument['type'];
  name: string;
  conflictCopyName: string;
  /** The document itself, deleted here while another device changed it, is back: there is no copy. */
  isRestored?: boolean;
}

/** A connection was changed or deleted here after another device had changed it. */
export interface ConnectionConflictEvent {
  connectionId: string;
  name: string;
  /** The copy that holds the change made here; absent when it was deleted here, and is back. */
  copyName?: string;
}

/** Every channel main pushes to a renderer, and its one payload. */
export interface IpcEvents {
  // Sync: "reload your list", no payload.
  'sync:connections-updated': undefined;
  'sync:projects-updated': undefined;
  'sync:documents-updated': undefined;
  /** A conflict-aware document conflicted with a remote edit and was saved as a conflict copy. */
  'sync:document-conflict': DocumentConflictEvent;
  'sync:connection-conflict': ConnectionConflictEvent;
  /** Whether this workspace may sync with the signed-in account changed (sign-in, sign-out, merge, pause). */
  'sync:status-changed': SyncStatus;
  /** The usage count was switched in this window or another. */
  'usage:status-changed': UsageStatus;

  /** Main is about to close/quit/install an update; renderer flushes pending document autosaves and replies via `app:flush-complete`. */
  'app:flush-before-close': { requestId: string };

  /** A database's structure changed in another window. */
  'schema:changed': IpcRequest<'schema:changed'>;

  /** Authoritative terminal notification for a background job (A4), after main finalization or crash. */
  'job:settled': JobSettledEvent;

  // AI assistant. Every push names its chat: a window can have several chats working at once.
  /** The assistant's settings were saved, in this window or another. */
  'ai:settings-changed': undefined;
  'ai:progress': { chatId: string; step: AIThinkingStep };
  'ai:text': { chatId: string; chunk: string };
  'ai:context-usage': { chatId: string; usage: AIContextUsage };
  'ai:client-actions': ChatScoped<{ callId: string; message: string; actions: AppAction[] }>;
  'ai:client-actions-cancelled': ChatScoped<{ callId: string }>;
  'ai:approval-request': ChatScoped<AIApprovalRequest>;
  'ai:approval-cancelled': ChatScoped<{ callId: string }>;
  'ai:present': ChatScoped<AIPresentRequest>;
  'ai:present-cancelled': ChatScoped<{ callId: string }>;
  'ai:plan-update': ChatScoped<AIPlanUpdate>;
  'ai:client-read': ChatScoped<{ callId: string; request: AIAppReadRequest }>;

  /** The native menu's action id (`open-recent:<id>`, `save`, …). */
  'menu:action': string;
  'window:fullscreen-changed': boolean;
  'updater:event': UpdaterEvent;
  'auth:token-received': AuthTokenReceived;

  'backup:check-progress': BackupCheckEvent;
  'backup:run-finished': BackupRunSummary;
  'backup:due': BackupDueEvent;

  /** An extension install from the catalog or a file moved on. */
  'extensions:progress': ExtensionProgress;
  /** An extension threw and is turned off until the app restarts. */
  'extensions:crashed': ExtensionCrash;
  /** Main asks the window to bring an extension's renderer half in or out; the window answers `extensions:live-done`. */
  'extensions:live': ExtensionLiveRequest;
}

export type IpcEvent = keyof IpcEvents;
