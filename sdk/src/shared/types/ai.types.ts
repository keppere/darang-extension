import type { RemoteKindId } from '@host/shared/kinds/core';
import { installedKindIds } from '@host/shared/kinds/registry';
import {
  installedSharedContributions,
  memoBySharedContributions
} from '@host/shared/sharedContributions';
// ──────────────────────────────────────────────
// shared/types/ai.types.ts
// Shared AI provider types — accessible in both main and renderer.
// ──────────────────────────────────────────────

import type { AIBlock, AIBlockAnswer } from '../ai/blocks';
import type {
  DashboardWidget,
  TableDefinition,
  ViewDefinition,
  TriggerDefinition,
  EventDefinition
} from './query.types';
import type { DialectId, DbEnvironment } from './connection.types';
import type { DocumentKind } from './document.types';

export type AIProvider =
  | 'lmstudio'
  | 'ollama'
  | 'gemini'
  | 'deepseek'
  | 'omniroute'
  | 'anthropic'
  | 'openai-compatible'
  /** The Antigravity CLI, signed in with a Google account. It is the model; there is no key. */
  | 'agy'
  /** Claude Code's `claude` CLI, signed in with a Claude account. It is the model and bills the user's plan. */
  | 'claude-cli';

/**
 * How a connection proves who the user is. `api-key` (the default) sends the key saved with the
 * connection. `ant-profile` (Anthropic only) uses the account the user signed in with through
 * Anthropic's `ant` CLI: Darang asks the CLI for a short-lived token and stores nothing.
 */
export type AIAuthMethod = 'api-key' | 'ant-profile';

/** A vendor CLI that carries a sign-in: `ant` (Anthropic API), `agy` (Antigravity) or `claude` (Claude Code). */
export type AICliKind = 'ant' | 'agy' | 'claude';

export interface AICliStatus {
  installed: boolean;
  signedIn: boolean;
  /** Where the CLI was found. */
  path?: string;
  /** What the CLI reported, or what to do next. Never contains a token. */
  detail?: string;
  /** `claude` only: signed in, but with an account that bills API credits and not a Claude plan. */
  billsApi?: boolean;
}

// ── AI tool domains ──────────────────────────────────────
// Every app surface the assistant can act on is tagged with one of these ids.
// `AI_TOOL_DOMAINS` is the single source of truth for the in-app "AI Tools"
// settings panel (label/description shown per domain) and for the on/off
// gate applied on both sides — the main process drops a disabled domain's
// protocol text from the system prompt, the renderer refuses to run one of
// its actions even if an older message still offers it.

export interface AIToolDomainMeta {
  id: string;
  label: string;
  description: string;
}

const CORE_AI_TOOL_DOMAINS_BEFORE = [
  {
    id: 'query-editor',
    label: 'Query Editor',
    description: 'Open new SQL tabs and replace the active tab’s SQL.'
  }
] as const satisfies readonly AIToolDomainMeta[];

const CORE_AI_TOOL_DOMAINS_AFTER = [
  {
    id: 'results-grid',
    label: 'Result Grid',
    description:
      'Read the rows currently shown in a query result to explain them, and insert, update, or delete rows directly in an open grid.'
  },
  {
    id: 'connections',
    label: 'Connections',
    description:
      'Switch the active connection/database, create or delete saved connections (never handles passwords), and test a connection.'
  },
  {
    id: 'schema-builder',
    label: 'Schema Builder',
    description:
      'Create or alter databases, tables, views, triggers, and events using the app’s structured schema builder. Dropping objects stays limited to the raw-SQL path with its own confirmation.'
  },
  {
    id: 'erd',
    label: 'ERD',
    description: 'Refresh the ERD diagram and auto-arrange its table layout.'
  },
  {
    id: 'export',
    label: 'Export',
    description: 'Run a table or database export to a file, another connection, or the clipboard.'
  },
  {
    id: 'workspace',
    label: 'Docs & Projects',
    description: 'Create, rename, or delete cloud documents and projects.'
  },
  {
    id: 'file-export',
    label: 'File & Clipboard',
    description:
      'Save AI-generated text to a file you choose via the native save dialog, or copy text to the clipboard.'
  },
  {
    id: 'tabs',
    label: 'Tabs & navigation',
    description:
      'Open the schema browser, ERD, query history, logs and other tool tabs, or a table; switch to, rename or close a tab; open the launcher.'
  },
  {
    id: 'forms',
    label: 'Forms & dialogs',
    description:
      'Open a form (new connection, backup job, export, create or rename database, run SQL file, drop sequence) already filled in for you to review. The assistant never submits a form: you press its button.'
  },
  {
    id: 'run',
    label: 'Run & refresh',
    description:
      'Run the query in a tab, refresh a chart board or one widget, stop a running query and format the SQL of a tab. A run that changes data or schema asks first, and the app’s own confirmations (production, DROP/TRUNCATE) still apply.'
  },
  {
    id: 'settings',
    label: 'Settings',
    description:
      'Open a Settings page and change plain preferences such as the theme, editor and terminal options. Never security, master key, updater, AI or credential settings, and never a confirmation you have switched on.'
  },
  {
    id: 'remote',
    label: 'Host and cluster pages',
    description:
      'Open the pages of a saved host or cluster: a terminal, its files or monitor, a cluster’s overview, lists, objects, pod logs and tools. The assistant only opens the page; you work in it.'
  },
  {
    id: 'help',
    label: 'Help & tours',
    description:
      'Point at a part of the app and walk you through it step by step (highlight an element, run a guided tour). It only draws an overlay: it never clicks, types or changes anything, so it stays available in Read-only mode.'
  },
  {
    id: 'query-execution',
    label: 'Run Queries While Answering',
    description:
      'Let the assistant run a read-only SELECT itself while forming an answer, so it can check real data instead of guessing — no click needed, but it is restricted to a single SELECT/WITH statement (no writes, no DDL, row-limited) and never runs anything else. Statements that change data or schema always still require your explicit approval on a proposed action. Only offered when the data policy lets this provider see row values (see “Data sent to the AI provider” above).'
  }
] as const satisfies readonly AIToolDomainMeta[];

export const aiToolDomains = memoBySharedContributions((): readonly AIToolDomainMeta[] => [
  ...CORE_AI_TOOL_DOMAINS_BEFORE,
  ...installedSharedContributions()
    .map(contribution => contribution.ai?.domain)
    .filter((domain): domain is AIToolDomainMeta => domain !== undefined),
  ...CORE_AI_TOOL_DOMAINS_AFTER
]);

export type AIToolDomain = string;

/**
 * How much the assistant may do on its own. `ask-all`: every proposed action asks first, with no
 * "don't ask again". `default`: safe actions run, writes ask (and can be remembered), destructive
 * ones always ask. `read-only`: the assistant is not offered any action; it can still answer and,
 * under the data policy, read with its own SELECT.
 */
export type AIActionMode = 'ask-all' | 'default' | 'read-only' | 'bypass';

/**
 * What the assistant may do on one connection. `off`: nothing, not even read. `read`: look only.
 * `read-write`: may change things, each change still asked (see shared/ai/policy/gate.ts).
 */
export type AIConnectionAccess = 'off' | 'read' | 'read-write';

/**
 * How the assistant talks to a model. `native` uses the provider's tool-calling API, `json` the
 * older "reply with one JSON object" protocol for models that cannot call tools. `auto` picks per
 * provider and model, and falls back to `json` if the server rejects tools.
 */
export type AIToolCallingMode = 'auto' | 'native' | 'json';

/**
 * How hard the `claude` CLI thinks before it answers (`claude --effort`). Lower is faster and uses less of the
 * user's plan; higher reasons more. Unset means the CLI's own default.
 */
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AIClaudeEffort = (typeof CLAUDE_EFFORTS)[number];

/**
 * What the assistant may send to a model provider. `schema-only`: names, types and keys, the
 * user's own open SQL and sanitised errors — no row values. `schema+samples` adds a few sample
 * rows. `full` adds query results. Applied in the main process; see `AIDataPolicy` handling in
 * `electron/services/ai/agent/dataPolicy.ts`.
 */
export type AIDataPolicy = 'schema-only' | 'schema+samples' | 'full';

export interface AIProviderConnection {
  id: string;
  name: string;
  provider: AIProvider;
  baseUrl?: string;
  apiKey?: string;
  /** Default `api-key`. */
  auth?: AIAuthMethod;
  /** `ant-profile` only: a named `ant` profile; empty means the active one. */
  authProfile?: string;
  defaultModel?: string;
  customModels?: string[];
  /** Default `auto`. */
  toolCalling?: AIToolCallingMode;
  /** `claude-cli` only: the CLI's effort level. Unset means its default. */
  effort?: AIClaudeEffort;
  /**
   * The user vouches that this endpoint runs on their own machine or network and never forwards
   * to a third party. Only then may it receive more than `schema-only` by default. Never inferred
   * from the URL: gateways answer on a private address and forward to the cloud.
   */
  local?: boolean;
  /**
   * The model's context window in tokens, set by the user. Overrides what the provider reports or
   * the built-in estimate, for any provider. Empty means detect it. For Ollama it is also the
   * `num_ctx` sent with each request (Ollama's own default is small enough to truncate the
   * instructions off the front of a long prompt).
   */
  contextWindow?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface AISettings {
  activeConnectionId?: string;
  connections?: AIProviderConnection[];
  provider?: AIProvider;
  // LM Studio (OpenAI-compatible local API)
  lmstudioBaseUrl?: string; // default: 'http://localhost:1234'
  lmstudioModel?: string; // empty string = use whatever model is currently loaded
  // Ollama
  ollamaBaseUrl?: string; // default: 'http://localhost:11434'
  ollamaModel?: string; // default: 'llama3'
  // Google AI Studio (Gemini API)
  geminiApiKey?: string;
  geminiModel?: string;
  // DeepSeek AI API
  deepseekApiKey?: string;
  deepseekModel?: string;
  // OmniRoute (local OpenAI-compatible gateway fronting many providers)
  omnirouteBaseUrl?: string; // default: 'http://localhost:20128'
  omnirouteApiKey?: string; // generated in the OmniRoute console → Endpoints
  omnirouteModel?: string; // default: 'auto' (let OmniRoute pick a route)
  // Anthropic API (or an Anthropic-compatible endpoint behind a custom base URL)
  anthropicBaseUrl?: string; // default: 'https://api.anthropic.com'
  anthropicApiKey?: string;
  anthropicModel?: string; // default: 'claude-sonnet-5'
  // Any OpenAI-compatible chat-completions endpoint (user-supplied base URL)
  openaiCompatibleBaseUrl?: string;
  openaiCompatibleApiKey?: string;
  openaiCompatibleModel?: string;
  /** Per-domain on/off gate for AI tool access. Missing entries default to enabled. */
  enabledToolDomains?: Partial<Record<AIToolDomain, boolean>>;
  /** Autonomy level for proposed actions. Unset means `default`. */
  actionMode?: AIActionMode;
  /**
   * How much database content may reach the model. Unset means the provider's default: everything
   * for a local model, `schema-only` for a third party (the user can raise a connection for any provider). A per-connection entry is keyed by the
   * database connection id. For third-party providers, consents are scoped per provider id under `byProvider`.
   */
  dataPolicy?: {
    default?: AIDataPolicy;
    byConnection?: Record<string, AIDataPolicy>;
    byProvider?: Record<
      string,
      {
        default?: AIDataPolicy;
        byConnection?: Record<string, AIDataPolicy>;
      }
    >;
  };
  /**
   * What the assistant may do on each connection (any kind), by connection id. Absent = the default
   * for that kind and environment (`defaultAccess` in shared/ai/policy/gate.ts).
   */
  connectionAccess?: Record<string, AIConnectionAccess>;
}

/** Result of a "Test Connection" probe — carries the failure reason, not just pass/fail. */
export interface AIConnectionTestResult {
  ok: boolean;
  /** Present when `ok` is false: the provider's error message, or a network/HTTP failure summary. */
  error?: string;
}

/** How full the model's context window is, sent after each request of a turn. */
export interface AIContextUsage {
  /** Tokens in the last request. */
  used: number;
  /** The model's window. */
  window: number;
  model: string;
  tier: 'frontier' | 'standard' | 'compact';
  /** Where the window came from: the user, the provider, a built-in guess. */
  source: 'override' | 'detected' | 'builtin' | 'default';
  /** True while `used` is our own estimate (before the provider counted, or when it never does). */
  estimated?: boolean;
}

/** Tokens billed for a turn. Zeroed rather than optional so turns can be summed. */
export interface AITokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/** A raw provider reply plus whatever usage the provider chose to report. */
export interface AICompletion {
  content: string;
  /** Reasoning trace, when the model produced one (separate from `content`). */
  thinking?: string;
  usage?: AITokenUsage;
}

/**
 * A step the assistant is working through during a single chat turn, pushed to
 * the UI as it happens.
 *
 * These are transient progress notes, not conversation: they are discarded the
 * moment the final answer arrives and are never persisted to the session.
 */
export interface AIThinkingStep {
  stage: 'context' | 'model' | 'schema' | 'query' | 'answer' | 'tool';
  label: string;
  /** Optional detail, e.g. the tables whose columns are being fetched. */
  detail?: string;
  /** Tool steps only: ties the end of a step to its start (the same id is sent twice). */
  id?: string;
  /** Tool steps only: still running, or how it ended. A step without a status has no end. */
  status?: 'running' | 'done' | 'error';
  /** Tool steps only, once ended: a few words on the result ("12 row(s)", "invalid"). */
  summary?: string;
  durationMs?: number;
  /** Tool steps: the tool's name, shown when the step is opened. */
  tool?: string;
  /**
   * What the step was given and what it produced (the tool's arguments and result, or the model's
   * reply), bounded, for the user to open and read while the turn runs. Live only, like the rest
   * of this type: never saved with the conversation.
   */
  input?: string;
  output?: string;
}

/**
 * What a finished turn records about itself: who answered and under which data policy. Saved with
 * the message. It deliberately holds no prompts, replies or tool output.
 */
export interface AITurnMeta {
  /**
   * The data policy this turn ran under. A later turn on a narrower policy withholds the prose of
   * an answer written under a wider one (it may quote row values); turns recorded before this field
   * existed are treated as `full`.
   */
  dataPolicy?: AIDataPolicy;
  provider: AIProvider;
  connectionName?: string;
  model: string;
  /** How many model requests the turn took, and which tools ran (in order). */
  modelCalls?: number;
  toolCalls?: { name: string; ok: boolean }[];
  /** Changes that ran in this turn without a card (Bypass mode, or a remembered approval), so the chat shows what was done. */
  changes?: AIRanChange[];
}

/** One change the assistant made without asking: where, what (secrets already masked) and how it ended. */
export interface AIRanChange {
  tool: string;
  connectionName: string;
  environment?: DbEnvironment;
  tier: 'write' | 'destructive';
  /** The SQL or command, masked and cut to {@link MAX_RAN_CHANGE_CHARS}. */
  operation: string;
  ok: boolean;
}

/** Most changes and most characters per change a turn records for the chat. */
export const MAX_RAN_CHANGES = 20;
export const MAX_RAN_CHANGE_CHARS = 1_000;

/**
 * A capped, token-budget-conscious preview of a query result — used wherever
 * the assistant needs to read data it didn't just fetch itself: the active
 * grid or a widget's last output.
 */
export interface AIResultPreview {
  rowCount: number;
  columns: { name: string; type: string }[];
  /** Sample rows, capped for token budget — not necessarily every row. */
  sampleRows: Record<string, unknown>[];
  truncated: boolean;
  /** Present when the query that produced this result failed. */
  error?: string;
  /** The query the rows came from, for main to mask them by. Not shown to the model. */
  statement?: string;
}

// ── Per-tool action unions ───────────────────────────────
// Each app surface the assistant can act on (query editor, results grid, ...)
// owns one union here. `AppAction` — the wire format used by the chat
// response, persistence, and the renderer's tool dispatcher — is just their
// sum (plus extension actions merged into `ExtensionAppActionMap`).

export type QueryEditorAction =
  | { type: 'create_query_tab'; sql: string; title?: string; execute?: boolean }
  | { type: 'update_query_editor'; sql: string; execute?: boolean };

export type ResultsGridAction =
  | {
      type: 'update_grid_row';
      /** Defaults to the active tab's result grid when omitted. */
      tabId?: string;
      /** Defaults to the grid's single editable table when omitted. */
      table?: string;
      pkValues: Record<string, unknown>;
      columnValues: Record<string, unknown>;
    }
  | {
      type: 'insert_grid_row';
      tabId?: string;
      table?: string;
      columnValues: Record<string, unknown>;
    }
  | {
      type: 'delete_grid_row';
      tabId?: string;
      table?: string;
      pkValues: Record<string, unknown>;
    };

export type ConnectionAction =
  | { type: 'switch_connection'; connectionId: string; database?: string }
  | {
      type: 'create_connection';
      name: string;
      dialect: DialectId;
      host: string;
      port: number;
      user: string;
      database?: string;
      ssl?: boolean;
    }
  | { type: 'test_connection'; connectionId: string }
  | { type: 'delete_connection'; connectionId: string };

// Schema builder is create/alter only — dropping tables/views/triggers/events/
// databases stays reachable through the query editor tool's raw-SQL path
// (DROP ... statements), gated by the existing risk-confirmation dialog,
// rather than getting dedicated destructive actions here.
export type SchemaBuilderAction =
  | { type: 'create_database'; name: string; collation?: string }
  | { type: 'create_table'; definition: TableDefinition; schema?: string }
  | { type: 'edit_table'; oldName: string; definition: TableDefinition; schema?: string }
  | { type: 'create_or_replace_view'; definition: ViewDefinition; schema?: string }
  | { type: 'create_trigger'; definition: TriggerDefinition; schema?: string }
  | { type: 'create_event'; definition: EventDefinition };

export type ErdAction = { type: 'refresh_erd' } | { type: 'rearrange_erd_layout' };

export type ExportAction = {
  type: 'run_export';
  selectedTables?: string[];
  selectedViews?: string[];
  selectedTriggers?: string[];
  selectedEvents?: string[];
  selectedFunctions?: string[];
  selectedSequences?: string[];
  format: 'sql' | 'csv' | 'json';
  destination: 'file' | 'connection' | 'clipboard';
  /** Suggested file name — the tool always prompts the native save dialog, this only pre-fills it. */
  suggestedFileName?: string;
  targetConnectionId?: string;
  targetDatabase?: string;
  options?: {
    includeStructure?: boolean;
    includeData?: boolean;
    includeDropTable?: boolean;
    createDatabase?: boolean;
    dropDatabase?: boolean;
    maxInsertSize?: number;
    csvDelimiter?: string;
    csvHeader?: boolean;
    jsonFormat?: 'array' | 'lines';
  };
};

export type WorkspaceAction =
  | {
      type: 'create_document';
      name: string;
      docType: string;
      content?: string;
    }
  | { type: 'rename_document'; id: string; name: string }
  | { type: 'delete_document'; id: string }
  | { type: 'create_project'; name: string }
  | { type: 'delete_project'; id: string };

export type FileAction =
  | { type: 'export_text_to_file'; content: string; suggestedFileName: string }
  | { type: 'copy_to_clipboard'; text: string };

// ── Reaching the rest of the app ─────────────────────────
// Tabs, forms, runs and settings. The closed sets are `as const` lists so
// the catalog's schemas, the prose and the renderer's handlers read the same words.

const CORE_AI_OPEN_TAB_KINDS_BEFORE = [
  'schema-browser',
  'erd',
  'query-history',
  'logs',
  'insights',
  'event-monitor',
  'roles',
  'extensions'
] as const;

const CORE_AI_OPEN_TAB_KINDS_AFTER = ['table'] as const;

export type CoreAIOpenTabKind =
  (typeof CORE_AI_OPEN_TAB_KINDS_BEFORE)[number] | (typeof CORE_AI_OPEN_TAB_KINDS_AFTER)[number];

export const aiOpenTabKinds = memoBySharedContributions((): readonly string[] => [
  ...CORE_AI_OPEN_TAB_KINDS_BEFORE,
  ...installedSharedContributions().flatMap(contribution => contribution.aiOpenTabKinds ?? []),
  ...CORE_AI_OPEN_TAB_KINDS_AFTER
]);
export type AIOpenTabKind = string;

const CORE_AI_LAUNCHER_APPS_BEFORE = ['schema', 'explorer', 'backup'] as const;
const CORE_AI_LAUNCHER_APPS_AFTER = ['extensions', 'settings'] as const;

/** The launcher's apps (`LAUNCHER_APP_IDS` in the renderer; a test keeps the two equal). */
export const aiLauncherApps = memoBySharedContributions((): readonly string[] => [
  ...CORE_AI_LAUNCHER_APPS_BEFORE,
  ...installedSharedContributions().flatMap(contribution => contribution.launcherAppIds ?? []),
  ...CORE_AI_LAUNCHER_APPS_AFTER
]);
export type AILauncherApp = string;

export type TabsAction =
  | {
      type: 'open_tab';
      kind: AIOpenTabKind;
      /** Defaults to the chat's own connection / database. `table` also takes `table` and `schema`. */
      connectionId?: string;
      database?: string;
      schema?: string;
      table?: string;
    }
  | { type: 'activate_tab'; tabId: string }
  | { type: 'close_tab'; tabId: string }
  | { type: 'rename_tab'; tabId: string; title: string }
  | { type: 'open_launcher'; appId: AILauncherApp; query?: string };

export const AI_FORM_IDS = [
  'connection',
  'backup-job',
  'export',
  'create-database',
  'rename-database',
  'run-sql-file',
  'drop-sequence'
] as const;
export type AIFormId = (typeof AI_FORM_IDS)[number];

/** What the connection form can be opened for: a database, or an installed kind's item. */
export type AIConnectionFormKind = 'db' | RemoteKindId;

/** The values of `AIConnectionFormKind` this window has (installed kinds are known only once they activated). */
export const aiConnectionFormKinds = (): readonly AIConnectionFormKind[] => [
  'db',
  ...installedKindIds()
];

/**
 * Opens a form already filled in. It never submits: the user reads it and presses its button. Only the
 * fields a form takes are read; which they are is in the domain's prose.
 */
export type FormsAction = {
  type: 'open_form';
  form: AIFormId;
  /** `connection`: what is being connected to (default `db`). */
  kind?: AIConnectionFormKind;
  /** `connection` with `kind: db`: the dialect id. Left out, the form starts at its type picker. */
  dialect?: string;
  /** `connection`: host, port, user, database, filePath… `backup-job`: name, source/target ids, schedule. Never a secret. */
  draft?: Record<string, unknown>;
  connectionId?: string;
  database?: string;
  schema?: string;
  /** `export`: one object instead of the whole database. */
  itemName?: string;
  itemType?: 'table' | 'view' | 'materialized_view' | 'trigger' | 'event';
  /** `drop-sequence` */
  seqName?: string;
  /** `run-sql-file` */
  filePath?: string;
  lockTarget?: boolean;
};

export type RunAction =
  | { type: 'run_query_tab'; tabId?: string; scope?: 'all' | 'cursor' | 'selection' }
  | { type: 'refresh_dashboard'; tabId?: string; widgetId?: string }
  | { type: 'stop_query'; tabId?: string }
  | { type: 'format_sql'; tabId?: string; mode?: 'sql' | 'minify' | 'compact' | 'none' };

export type SettingsAction =
  | { type: 'open_settings'; page: string }
  | { type: 'set_setting'; id: string; value: string | number | boolean };

// ── Help and guided tours ────────────────────────────────
// Walkthrough mode: the window draws a spotlight over a part of the app and a caption. Nothing is clicked
// or changed. The targets are a fixed vocabulary of stable ids; the window lists the ones mounted right now
// in `ui_snapshot`.

export const AI_UI_TARGETS = [
  { id: 'tab-bar', label: 'The list of open tabs (in the sidebar)' },
  { id: 'navigator', label: 'The left navigator sidebar (sessions, hosts, clusters, open tabs)' },
  { id: 'launcher-button', label: 'The launcher search bar in the top bar (Alt+L)' },
  { id: 'run-button', label: 'The Run button of the query editor toolbar' },
  { id: 'results-grid', label: 'The results grid under the editor' },
  { id: 'settings-button', label: 'The Settings button at the bottom right of the left sidebar' },
  { id: 'ai-panel', label: 'The AI assistant panel on the right' },
  { id: 'connection-dialog', label: 'The new / edit connection dialog' },
  { id: 'sql-editor', label: 'The SQL editor of the active query tab' },
  { id: 'status-bar', label: 'The status bar at the bottom' },
  { id: 'schema-browser', label: 'The Schema browser tab' },
  {
    id: 'left-sidebar-tabs',
    label: 'The header of the left sidebar (workspace selector and Home)'
  },
  { id: 'backup', label: 'The Backup tab' }
] as const;
export type AIUiTargetId = (typeof AI_UI_TARGETS)[number]['id'];

export type HelpAction =
  | { type: 'highlight_element'; target: string; text?: string }
  | { type: 'start_tour'; steps: { target: string; text: string }[] };

/**
 * Extension app actions, keyed by extension id. Each extension merges its action union here so
 * `AppAction` stays a single discriminated union without naming extensions in core.
 */
export interface ExtensionAppActionMap {}

/**
 * The actions that open a connection kind's pages (`open_ssh`), keyed by kind id. Kept apart from `ExtensionAppActionMap`
 * because their specs come from the installed kinds at run time (`KindCore.ai.actions`), not from the core catalog.
 */
export interface RemoteAppActionMap {}

export type RemoteAppAction = RemoteAppActionMap[keyof RemoteAppActionMap];

export type ExtensionAppAction =
  ExtensionAppActionMap[keyof ExtensionAppActionMap] | RemoteAppAction;

export type CoreAppAction =
  | QueryEditorAction
  | ResultsGridAction
  | ConnectionAction
  | SchemaBuilderAction
  | ErdAction
  | ExportAction
  | WorkspaceAction
  | FileAction
  | TabsAction
  | FormsAction
  | RunAction
  | SettingsAction
  | HelpAction;

export type AppAction = CoreAppAction | ExtensionAppAction;

export interface AIClarificationQuestion {
  id: string;
  question: string;
  options?: string[];
}

export interface AIChatClarifyResponse {
  clarify_questions: AIClarificationQuestion[];
}

/**
 * Final AI chat response — sent when the AI has enough context to answer.
 */
export interface AIChatFinalResponse {
  message: string;
  sql?: string;
  actions?: AppAction[];
  /**
   * The actions were already shown, approved and run while the turn was in progress (the model saw
   * how each one went), so the renderer must not offer them again.
   */
  actionsHandled?: boolean;
  /** Everything the model showed this turn besides plain text, in order (cards, forms, plans…). */
  blocks?: AIBlock[];
}

/** How one proposed action ended, as reported back to the model during the turn. */
export interface AIActionOutcome {
  status: 'success' | 'error' | 'skipped' | 'cancelled';
  /** Present for `error`, and for `cancelled` when there is a reason (the user never answered). */
  error?: string;
  /** Present for `success` when the action made or changed something the model may act on next. */
  result?: AIActionResult;
}

/**
 * What an action left behind, for the model: the id of the tab, widget or document it
 * made, and counts. Ids, names and numbers only, never row values, so it needs no data policy.
 */
export type AIActionResult = Record<string, string | number | boolean | string[]>;

/** Something the assistant asks the window about the app, mid-turn. No approval: it only reads. */
export type AIAppReadRequest =
  | { kind: 'tabs' }
  | { kind: 'tab'; tabId?: string }
  /** The workspace's saved documents of one kind by name, or one of them with its content. */
  | { kind: 'documents'; documentKind: string; documentId?: string }
  /** What is on screen: tabs, open dialogs and their fields, panels, what the assistant can point at. */
  | { kind: 'ui-snapshot'; scope?: 'active' | 'tabs' | 'dialogs' | 'all' };

/** The window's answer. `tab` has the shape of the turn-start context's active tab. */
export interface AIAppReadReply {
  tabs?: (AIAppContext['openTabs'][number] & { active: boolean })[];
  tab?: NonNullable<AIAppContext['activeTab']>;
  connections?: AIAppContext['connections'];
  /** Answer to a `documents` request. `content` only when one was asked for. */
  documents?: { id: string; name: string; content?: string }[];
  /** Answer to a `ui-snapshot` request. */
  snapshot?: AIUiSnapshot;
  error?: string;
}

/** What the window reports for `ui_snapshot`. Bounded by the sender; never holds row values or secrets. */
export interface AIUiSnapshot {
  activeTabId?: string;
  tabs: {
    id: string;
    title: string;
    /** The tab kind name (query, document, table, erd, terminal, kube-list, …). */
    kind: string;
    connectionId?: string;
    database?: string;
    active: boolean;
  }[];
  /** Open dialogs and forms; `fields` only for forms that registered them. */
  dialogs: {
    id: string;
    title?: string;
    fields?: {
      name: string;
      label?: string;
      value?: string | number | boolean | null;
      error?: string;
    }[];
  }[];
  settingsPage?: string;
  panels: { leftSidebar?: string; rightSidebarOpen: boolean; settingsOpen?: boolean };
  /** Element ids the assistant may point at with `highlight_element` / a tour. */
  targets: { id: string; label: string }[];
  /** Commands available right now (action type names), to save the model a guess. */
  commands?: string[];
}

/**
 * Pushed (`ai:present`) when the model shows blocks and may wait for the user's answers (choice,
 * confirm, form). Already validated by `parseBlocks` in main. The turn waits for `ai:present-result`.
 */
export interface AIPresentRequest {
  callId: string;
  blocks: AIBlock[];
}

export interface AIPresentResult {
  callId: string;
  answers: AIBlockAnswer[];
  /** The user closed the question without answering (or pressed Stop). */
  dismissed?: boolean;
}

/**
 * Every push of a chat turn and every answer to one names its chat (`chatId`), because several chats of one
 * window can work at once. A window ignores a push for a chat it does not hold; main accepts an answer only
 * from the window and chat that were asked.
 */
export type ChatScoped<T> = T & { chatId: string };

/** Pushed (`ai:plan-update`) when the model updates its plan: the chat shows the plan block live. */
export interface AIPlanUpdate {
  steps: {
    id: string;
    title: string;
    status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
    note?: string;
  }[];
}

/**
 * Intermediate AI response — returned when the AI needs more schema detail before
 * it can build a query. The app fetches the requested tables and re-calls the AI.
 */
export interface AIChatNeedsSchemaResponse {
  needs_schema: string[];
  query_objective?: string;
}

/**
 * Intermediate AI response — the assistant wants to run a read-only query
 * itself and read the actual rows back before finishing its answer (Shape D).
 * Only honored when the `query-execution` tool domain is enabled; the SQL
 * is vetted as a single read-only statement before it runs.
 */
export interface AIChatExecuteQueryResponse {
  execute_query: string;
  query_purpose?: string;
}

/**
 * Union of all possible AI chat response shapes.
 */
export type AIChatResponse =
  | AIChatFinalResponse
  | AIChatNeedsSchemaResponse
  | AIChatClarifyResponse
  | AIChatExecuteQueryResponse;

/**
 * What a completed chat turn hands back: the parsed model reply plus the
 * measurements the UI shows underneath it. Usage is absent when the provider
 * does not report it (several local runtimes do not).
 */
export interface AIChatResult {
  response: AIChatResponse;
  usage?: AITokenUsage;
  /** Wall-clock time for the whole turn, including any schema round-trip. */
  durationMs: number;
  /** Who answered and under which data policy. */
  turnMeta?: AITurnMeta;
}

export interface AISidebarSchemaTable {
  name: string;
  type: string;
  columns: { name: string; type: string }[];
}

export interface AIAppContext {
  activeTab?: {
    id: string;
    title: string;
    isDashboardTab: boolean;
    documentKind?: DocumentKind;
    /** What a tab without a document is: `query`, `table`, `schema`, … */
    tabKind?: string;
    isBrowseTab: boolean;
    sql: string;
    error?: string;
    connectionId: string;
    database?: string;
    /**
     * Populated for widget-board tabs (one entry per widget) in the persisted
     * widget config shape plus `resultPreview` of its last output when available.
     * Absent when the owning extension tool domain is disabled.
     */
    dashboardWidgets?: (Omit<DashboardWidget, 'id' | 'output' | 'isRunning' | 'error'> & {
      id: string;
      resultPreview?: AIResultPreview;
    })[];
    /**
     * Populated for readable extension documents (e.g. Markdown text) when the owning tool
     * domain is enabled.
     */
    documentContent?: string;
    /**
     * Populated when the active tab has a query result on screen (query
     * editor or browse tab — widget results are carried on `dashboardWidgets`)
     * — a capped preview of the current grid so the assistant can
     * explain/summarize it without any approval step. Row/column data never
     * leaves the machine when the `results-grid` tool domain is disabled.
     */
    resultPreview?: AIResultPreview;
  };
  openTabs: {
    id: string;
    title: string;
    isDashboardTab: boolean;
    documentKind?: DocumentKind;
    /** As on `activeTab`. */
    tabKind?: string;
    connectionId: string;
    database?: string;
  }[];
  connections: {
    id: string;
    name: string;
    dialect: string;
    /** The tag the user gave it. Absent: untagged. Main re-reads the saved config; this is a hint. */
    environment?: DbEnvironment;
    /** Whether the user has this connection open right now (a hint: main checks the live state). */
    connected?: boolean;
  }[];
  /**
   * The saved items of the extensions' kinds (remote hosts, clusters) the workspace offers the assistant (a hint, like
   * `connections`: main re-checks the id when a tool opens it, and the policy gate reads the real tag).
   */
  remotes?: {
    kind: RemoteKindId;
    id: string;
    name: string;
    environment?: DbEnvironment;
    /** The item's own read-only switch (a cluster's), for a kind that has one. */
    readOnly?: boolean;
  }[];
  /** The activity bar tab the user is currently viewing */
  activeSidebarView?:
    | 'explorer'
    | 'folders'
    | 'history'
    | 'tools'
    | 'insights'
    | 'logs-queries'
    | 'event-monitor'
    | 'erd';
  /** Extra context data relevant to the active sidebar view */
  sidebarContext?: {
    /** Populated when activeSidebarView === 'explorer' */
    schemaContext?: {
      connectionName: string;
      database: string;
      tables: AISidebarSchemaTable[];
    };
    /** Populated when activeSidebarView === 'history' */
    historyContext?: {
      recentQueries: {
        sql: string;
        status: 'success' | 'error';
        executedAt: string;
        executionTimeMs: number;
      }[];
    };
    /** Populated when activeSidebarView === 'folders' */
    foldersContext?: {
      documents: {
        name: string;
        type: DocumentKind;
        connectionId?: string;
        database?: string;
        updatedAt: string;
      }[];
    };
    /** Populated when activeSidebarView === 'event-monitor' */
    eventMonitorContext?: {
      events: {
        name: string;
        status: string;
        type: string;
        schedule: string; // human-readable schedule description
        lastExecuted?: string;
      }[];
    };
    /** Populated when activeSidebarView === 'insights' */
    insightsContext?: {
      connectionName: string;
      database: string;
      runningQueries: { pid: string | number; query: string; state: string; durationMs: number }[];
      connectionStats?: { connected: number; active: number };
    };
    /** Populated when activeSidebarView === 'logs-queries' */
    logsQueriesContext?: {
      connectionName: string;
      database: string;
      runningQueries: { pid: string | number; query: string; state: string; durationMs: number }[];
      topQueryStats: {
        query: string;
        calls: number;
        meanMs: number;
        maxMs: number;
        rows: number;
      }[];
    };
  };
}

// ── Approvals the main process asks for, and the audit trail ───────────────────────────────────

/**
 * What an operation acts on: a database, the app's UI, or an extension kind's item, named by the kind's id (older audit
 * rows may carry a kind's `legacyOperationKinds` word instead).
 */
export type AIOperationKind = 'db' | 'ui' | RemoteKindId;

/**
 * Pushed (`ai:approval-request`) to the window that owns the turn when the policy gate says a change
 * must be approved. The turn waits for `ai:approval-result`. `operation` is the exact text that will
 * run (SQL, command line, manifest), so the card can show what is being approved and nothing else.
 */
export interface AIApprovalRequest {
  callId: string;
  kind: AIOperationKind;
  connectionId: string;
  connectionName: string;
  environment?: 'development' | 'staging' | 'production';
  tier: 'write' | 'destructive';
  /** The exact SQL, command line or manifest. Bounded to 8,000 characters by the sender. */
  operation: string;
  /** One line: "Update 3 rows in orders". */
  summary: string;
  /** Why this needs a person (from the gate). */
  reason: string;
  /** The card must make the user type the connection's name before approving. */
  requireTypedName: boolean;
  /** The card may offer "don't ask again for this kind of change on this connection". */
  allowRemember: boolean;
}

export interface AIApprovalResult {
  callId: string;
  decision: 'approve' | 'decline';
  /** Remember the approval for this connection and kind (honoured only when `allowRemember`). */
  remember?: boolean;
  /** What the user typed when `requireTypedName`; main compares it with the connection's name. */
  typedName?: string;
}

/** One row of the audit trail (`ai:audit-list`). */
export interface AIAuditEntry {
  id: string;
  turnId?: string | null;
  connectionId: string;
  kind: AIOperationKind;
  operation: string;
  tier: 'read' | 'write' | 'destructive';
  decision: 'allowed' | 'approved' | 'declined' | 'denied' | 'skipped';
  outcome: 'ok' | 'error' | 'cancelled' | 'not-run';
  detail?: string | null;
  durationMs?: number | null;
  createdAt: string;
}
