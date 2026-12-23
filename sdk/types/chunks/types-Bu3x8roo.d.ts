import { RemoteKindId } from '@host/shared/kinds/core';
import { PolicyKind } from '@shared/utils/aiDataPolicy';
import { ColumnInfo, ForeignKeyInfo, IndexInfo, QueryResult } from '@shared/types/query.types.js';
import { AIProvider, AITokenUsage, AIDataPolicy as AIDataPolicy$1, AppAction, AIActionOutcome, AIAppReadRequest, AIAppReadReply, AIToolDomain } from '@shared/types/ai.types.js';
import { DbEnvironment, ConnectionConfig, DialectId } from '@shared/types/connection.types';
import { AIDataPolicy, AIOperationKind, AISettings, AIApprovalRequest, AIApprovalResult } from '@shared/types/ai.types';
import { ActionTier } from '@shared/ai/policy/gate';
import { AIBlockAnswer, AIBlock, AIPlanStep } from '@shared/ai/blocks';
import { RemoteAccessKind, RemoteAccessMap } from '@host/main/ai';

/** A tool the model may call. `parameters` is a JSON Schema object. */
interface LLMToolSpec {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}
/** A finished tool call. */
interface LLMToolCall {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
    /** Set when the model's arguments were not valid JSON: the raw text, so the loop can say so. */
    argumentsError?: string;
    /**
     * The provider's own object for this call, echoed back verbatim on the next request. Providers
     * hang vendor fields on tool calls (Gemini thought signatures, extra_content) that must survive
     * the round trip; keeping the raw object means no per-vendor code.
     */
    raw?: unknown;
}
type LLMMessage = {
    role: 'system';
    content: string;
} | {
    role: 'user';
    content: string;
} | {
    role: 'assistant';
    content: string;
    toolCalls?: LLMToolCall[];
    /**
     * The provider's own form of this turn, when it must be sent back exactly (Anthropic thinking
     * blocks are signed and belong to the turn that produced them). Only the provider named in
     * `provider` reads it; everyone else uses `content` and `toolCalls`.
     */
    raw?: LLMRawTurn;
} | {
    role: 'tool';
    toolCallId: string;
    name: string;
    content: string;
    isError?: boolean;
};
/** A provider's verbatim copy of an assistant turn. */
interface LLMRawTurn {
    provider: AIProvider;
    blocks: unknown[];
}
/** What a streaming request reports while it runs. */
type LLMEvent = {
    type: 'text';
    delta: string;
} | {
    type: 'reasoning';
    delta: string;
};
type LLMStopReason = 'stop' | 'tool_calls' | 'length' | 'other';
interface LLMRequest {
    messages: LLMMessage[];
    tools?: LLMToolSpec[];
    /**
     * `none` keeps the tools described but forbids calling them. Used when the step budget is spent:
     * the history still holds tool calls and results, and some APIs reject that without definitions.
     */
    toolChoice?: 'auto' | 'none';
    /** Ask for a single JSON object where the provider supports it (the JSON-protocol fallback). */
    jsonMode?: boolean;
    temperature?: number;
}
interface LLMResult {
    /** Visible answer text (reasoning removed). */
    content: string;
    /** Reasoning trace, from a dedicated field or `<think>` tags. */
    reasoning?: string;
    toolCalls: LLMToolCall[];
    /** Set when the turn must be replayed verbatim on the next request (see `LLMRawTurn`). */
    raw?: LLMRawTurn;
    usage?: AITokenUsage;
    stopReason: LLMStopReason;
}
interface LLMCallOptions {
    signal?: AbortSignal;
    /** Called with each text/reasoning delta as it arrives. */
    onEvent?: (event: LLMEvent) => void;
}
interface ProviderCaps {
    /** Native tool calling is available for this provider/model. */
    tools: boolean;
    /** The provider honours a JSON-object response mode. */
    jsonMode: boolean;
}
interface LLMProvider {
    /** Which configured provider this is (for trajectories and error messages). */
    readonly kind: AIProvider;
    readonly model: string;
    readonly caps: ProviderCaps;
    complete(req: LLMRequest, opts?: LLMCallOptions): Promise<LLMResult>;
}

interface TableDetails {
    table: string;
    columns: ColumnInfo[];
    foreignKeys: ForeignKeyInfo[];
    indexes: IndexInfo[];
}
declare class SchemaCatalog {
    readonly tables: string[];
    private readonly db?;
    private readonly details;
    constructor(tables: string[], db?: DbAccess | undefined);
    /** Resolve what the model typed to real table names: exact (any case), then confident fuzzy matches. */
    resolve(requested: string[]): {
        found: string[];
        missing: string[];
    };
    search(query: string, limit?: number): string[];
    /** Columns, keys and indexes for one table, fetched once per turn. Null when it cannot be read. */
    describe(table: string): Promise<TableDetails | null>;
}

/** Why a host or cluster could not be opened for the assistant. */
type RemoteAccessFailure = 'needs-user' | 'locked' | 'unreachable' | 'not-found';
/** What the broker needs of any remote access (a host session, a cluster view): who it is and how to close it. */
interface RemoteAccess {
    readonly name: string;
    readonly environment?: DbEnvironment;
    /** A cluster's read-only switch, as its saved connection says. */
    readonly readOnly?: boolean;
    /** Give the session back. Safe to call twice. */
    close(): void;
}
type CreateRemoteAccessResult<A extends RemoteAccess> = {
    ok: true;
    access: A;
} | {
    ok: false;
    kind: RemoteAccessFailure;
    error: string;
};

/** What a connection is: a database, or an extension's kind (a remote host, a cluster). */
type ConnectionKind = 'database' | RemoteKindId;
/** What the renderer says the workspace offers. A hint: `getConfig` has the last word for databases. */
interface OfferedConnection {
    id: string;
    name: string;
    dialect: string;
    /** Absent: a database. */
    kind?: ConnectionKind;
    environment?: DbEnvironment;
    connected?: boolean;
    /** A cluster's read-only switch, as the window saw it (the worker and the gate read the real one). */
    readOnly?: boolean;
}
/** A connection as the model sees it. */
interface BrokerConnection {
    id: string;
    name: string;
    /** The kind's id for an extension's kind. */
    dialect: string;
    kind: ConnectionKind;
    environment?: DbEnvironment;
    connected: boolean;
    isPrimary: boolean;
    readOnly?: boolean;
    /** What the assistant may do here (the user's setting or the default for this kind). Unset until bound. */
    access?: 'read' | 'read-write';
}
interface ConnectionBrokerDeps {
    offered: OfferedConnection[];
    /** The connection and database this chat is bound to. */
    primary?: {
        connectionId: string;
        database: string;
    };
    /** `connectionManager.getConfig`: the saved config (undefined: it does not exist). */
    getConfig(id: string): ConnectionConfig | undefined;
    /** `connectionManager.ensureAdapter`: reuse the open session or open an implicit one. */
    ensureAdapter(id: string): Promise<unknown>;
    /** `connectionManager.releaseImplicit`: give back what `ensureAdapter` took. */
    releaseImplicit(id: string): Promise<void>;
    /** The assistant's window onto a database of an open connection. */
    buildDb(id: string, database: string): DbAccess | undefined;
    /** The data policy that applies to content of this connection (replaced by `bindPolicy`). */
    policyFor(id: string, kind: ConnectionKind): AIDataPolicy;
    /** Open the assistant's access to an extension kind's saved item. Default: what the extension registered. */
    openRemote?(kind: RemoteKindId, id: string): Promise<CreateRemoteAccessResult<RemoteAccess>>;
    /** Whether the user has the connection open right now. Absent: what the renderer said. */
    isConnected?(id: string): boolean;
}
type BrokerResolve = {
    ok: true;
    connection: BrokerConnection;
} | {
    ok: false;
    error: string;
};
interface BrokerTarget {
    db: DbAccess;
    /** The tables of `database`, listed once per turn. */
    catalog: SchemaCatalog;
    connection: BrokerConnection;
    database: string;
    /** The policy of THIS connection, never the chat's own. */
    policy: AIDataPolicy;
}
type BrokerDbResult = ({
    ok: true;
} & BrokerTarget) | {
    ok: false;
    error: string;
};
/** A remote host or cluster the broker opened, with the policy that governs ITS content. */
type BrokerRemote<A> = {
    ok: true;
    access: A;
    connection: BrokerConnection;
    policy: AIDataPolicy;
} | {
    ok: false;
    error: string;
};
interface ConnectionBroker {
    /** The connections the model may use (all kinds, or one), with the chat's own database marked. */
    list(kind?: ConnectionKind): BrokerConnection[];
    /**
     * A connection by id or name, among the connections of `kind` (default: databases). No `ref`:
     * the chat's own database, or for another kind the only one offered.
     */
    resolve(ref?: string, kind?: ConnectionKind): BrokerResolve;
    /** Open (if need be) and return a database of a connection, with its catalog and policy. */
    db(ref?: string, database?: string): Promise<BrokerDbResult>;
    /** Open (once per turn) the assistant's access to an extension kind's item the workspace offers (a remote host, a cluster). */
    remote<K extends RemoteAccessKind>(kind: K, ref?: string): Promise<BrokerRemote<RemoteAccessMap[K]>>;
    /**
     * The name, tag and read-only switch of a host or cluster this turn has opened, as the saved
     * connection reports them (the window's say-so is not used). The policy gate reads it.
     */
    remoteConfig(id: string): {
        name: string;
        environment?: DbEnvironment;
        readOnly?: boolean;
    } | undefined;
    /**
     * Use this data policy resolver from now on. The turn knows the provider only after the broker is
     * made; until then every connection counts as `schema-only`.
     */
    bindPolicy(policyFor: (connectionId: string, kind: ConnectionKind) => AIDataPolicy): void;
    /**
     * Connections of any kind the user switched the assistant off for (`connectionAccess` = `off`) do not exist
     * for the model: they are not listed, resolved or opened. The turn binds it from the settings.
     */
    bindAccess(isOff: (connectionId: string, kind: ConnectionKind) => boolean, levelOf?: (c: BrokerConnection) => 'read' | 'read-write'): void;
    /** Close every session this turn opened. Safe to call any number of times. */
    release(): Promise<void>;
}
declare function createConnectionBroker(deps: ConnectionBrokerDeps): ConnectionBroker;

type AuditKind = AIOperationKind;
type AuditDecision = 'allowed' | 'approved' | 'declined' | 'denied' | 'skipped';
type AuditOutcome = 'ok' | 'error' | 'cancelled' | 'not-run';
interface AuditEntry {
    turnId?: string;
    connectionId: string;
    kind: AuditKind;
    /** The SQL statement, command line, or "verb resource". Truncated and redacted here. */
    operation: string;
    tier: 'read' | 'write' | 'destructive';
    decision: AuditDecision;
    outcome: AuditOutcome;
    /** A short note: the error text, the reason for a denial. */
    detail?: string;
    durationMs?: number;
}

interface AuthorizeRequest {
    kind: AIOperationKind;
    connectionId: string;
    /** The tool asking, e.g. `execute_sql`. With `tier` it is the key of a "don't ask again" grant. */
    tool: string;
    tier: ActionTier;
    /** The exact SQL, command line or manifest. Redacted and bounded here before it is shown or stored. */
    operation: string;
    /** One line for the card: "Update rows in orders". */
    summary: string;
    /** The target refuses writes itself (a read-only cluster). */
    targetReadOnly?: boolean;
    /**
     * `operation` is already masked as far as it must be (a Secret's values replaced by their size), and the
     * card shows it as it is: the person approving must see what will run. The audit row is still redacted.
     */
    shownAsIs?: boolean;
}
type AuthorizeResult = {
    allowed: true;
    auditId: string;
    /** The user said yes to this exact call. A call the gate let through on its own (a read) is not approved. */
    approved?: boolean;
    /** A card was answered for this call. False: the gate let it through itself (bypass mode, a remembered approval, a read). */
    asked?: boolean;
    /** Where it runs and what it is, as the gate saw them: the saved name and tag, and the operation with secrets masked. */
    connectionName?: string;
    environment?: DbEnvironment;
    operation?: string;
    /** Say how it ended. Call once; later calls do nothing. `durationMs` defaults to the time since this answer. */
    finish(outcome: AuditOutcome, detail?: string, durationMs?: number): void;
} | {
    allowed: false;
    /** Text the model can relay to the user; it never says how to get around the refusal. */
    message: string;
    auditId: string;
};
type Authorize = (request: AuthorizeRequest) => Promise<AuthorizeResult>;
interface AuditSink {
    /** Write the row and return its id. May throw; the action is then not allowed. */
    record(entry: AuditEntry): string;
    /** Fill in the outcome. Failures are the sink's to swallow. */
    complete(id: string, result: {
        outcome: AuditOutcome;
        detail?: string;
        durationMs?: number;
    }): void;
}
interface AuthorizerDeps {
    /** The settings the gate reads, fetched at decision time so a change the user makes mid-turn counts. */
    getSettings(): Promise<Pick<AISettings, 'connectionAccess' | 'actionMode'>>;
    /** The saved connection: its name (typed on production) and tag. Undefined: it no longer exists. */
    /** `readOnly`: the saved connection itself refuses writes (a file opened read-only, a read-only cluster). */
    getConfig(connectionId: string): {
        name: string;
        environment?: DbEnvironment;
        readOnly?: boolean;
    } | undefined;
    hasGrant(connectionId: string, actionKey: string): boolean;
    storeGrant(connectionId: string, actionKey: string): void;
    /** Ask the window that owns the turn. `'unavailable'`: there is no window to ask. */
    requestApproval(request: AIApprovalRequest): Promise<AIApprovalResult | 'unavailable'>;
    audit: AuditSink;
    /** The turn these operations belong to, recorded on every audit row. */
    turnId: string;
    /** The turn's cancel signal. A stopped turn runs nothing, even if an approval arrives late. */
    signal?: AbortSignal;
    now?(): number;
}
declare function createAuthorizer(deps: AuthorizerDeps): Authorize;

/** What `ctx.present` reports back to the `present` tool. */
type PresentReply = 
/** Shown; nothing to wait for. */
{
    status: 'shown';
} | {
    status: 'answered';
    answers: AIBlockAnswer[];
}
/** The user closed the card, pressed Stop, reloaded, closed the window, or never answered. */
 | {
    status: 'unanswered';
    reason: string;
};
/** The blocks a turn has shown so far. One per turn; the `present` and `update_plan` tools write to it. */
interface PresentedLog {
    /**
     * Make room for these blocks. Returns the ones that were accepted and why the others were not:
     * the per-turn cap, an interactive block whose id an earlier call already used. A plan block
     * replaces the turn's earlier plan instead of adding a second one.
     */
    add(blocks: AIBlock[]): {
        accepted: AIBlock[];
        problems: string[];
    };
    /** Replace the turn's plan (added in place on first use). False when the turn has no room left for one. */
    setPlan(steps: AIPlanStep[]): boolean;
    recordAnswers(answers: AIBlockAnswer[]): void;
    /** Everything shown, in order (a fresh array). */
    blocks(): AIBlock[];
    answers(): AIBlockAnswer[];
}

/** What running a changing statement reports: counts only. */
interface ExecuteCounts {
    /** Rows changed, summed over the script, when the driver says. */
    rowsAffected?: number;
    /** Rows the statement(s) returned (RETURNING / OUTPUT), counted and dropped. */
    rowCount: number;
    /** More rows came back than were counted. */
    truncated: boolean;
    /** How many statements the script held. */
    statements: number;
}
/**
 * Everything the agent may ask of the live database. The IPC handler builds one from the adapter;
 * tests build a fake. Keeping it this narrow is what makes the loop testable without a database
 * and keeps adapter calls in one reviewed place.
 */
interface DbAccess {
    dialect: DialectId;
    database?: string;
    getColumns(table: string): Promise<ColumnInfo[]>;
    getForeignKeys(table: string): Promise<ForeignKeyInfo[]>;
    getIndexes(table: string): Promise<IndexInfo[]>;
    /** The tables and views of this database (default schema), by name. */
    listTables(): Promise<string[]>;
    /** The databases the connection can see; used to pick one when the connection names none. */
    getDatabases(): Promise<string[]>;
    /**
     * Run one already-vetted read-only statement, stopping the driver at `maxRows`. When `signal`
     * aborts, the statement itself is cancelled in the database, not just abandoned.
     */
    runReadOnly(sql: string, maxRows: number, signal?: AbortSignal): Promise<QueryResult>;
    /**
     * Run a statement or script that may CHANGE data or schema. Only `execute_sql` calls it, and only
     * after the policy gate said yes. Returns counts, never row values: a RETURNING / OUTPUT result is
     * counted, not shown. A script runs one statement at a time and stops at the first failure.
     * When `signal` aborts, the running statement is cancelled in the database.
     */
    execute(sql: string, signal?: AbortSignal): Promise<ExecuteCounts>;
    /** Plan a statement without running it. Rejects with the database's own error text. */
    explain(sql: string, signal?: AbortSignal): Promise<void>;
    /** The engine itself refuses writes on this connection (otherwise SQL analysis is the only guard). */
    nativeReadOnly: boolean;
}
/** What a tool reports back to the model. */
interface ToolResult {
    /** Text for the model. Wrapped as untrusted data by the loop. */
    content: string;
    isError?: boolean;
    /** One short line for the progress UI and the trajectory ("3 tables", "50 rows"). */
    summary?: string;
    /**
     * Ends the turn after this result (the tool changed something the rest of the turn was built on,
     * e.g. the active connection). The text is the answer to give if the model said nothing.
     */
    endTurn?: string;
    /** The actions this call handed to the app (whatever happened to them), so the turn can return them. */
    proposed?: AppAction[];
}
interface AgentToolContext {
    db?: DbAccess;
    policy: AIDataPolicy$1;
    dialect?: string;
    /** "Run Queries While Answering" is switched on in AI Tools settings. */
    queryExecutionEnabled: boolean;
    catalog: SchemaCatalog;
    signal?: AbortSignal;
    /**
     * Hand proposed actions to the app and wait for how each one went (the user may have to approve
     * them first). When present, `propose_actions` does not end the turn: the outcomes go back to
     * the model, which can react. Absent (JSON protocol, tests), it ends the turn as before.
     */
    runClientActions?: (call: {
        message: string;
        actions: AppAction[];
    }) => Promise<AIActionOutcome[]>;
    /** Ask the window about the app (open tabs, a tab's content). Absent when no window can answer. */
    readApp?: (request: AIAppReadRequest) => Promise<AIAppReadReply>;
    /**
     * The data policy for content that belongs to a given connection. `kind` defaults to a database;
     * a remote host or a cluster is judged by its own setting.
     */
    policyFor?: (connectionId: string | undefined, kind?: PolicyKind) => AIDataPolicy$1;
    /** The settings switches, so content of a surface the user turned off is not described. */
    toolDomains?: Partial<Record<AIToolDomain, boolean>>;
    /**
     * Reaches the other connections of the workspace. Absent: the model has the chat's own
     * connection only (the JSON protocol's tests, a chat with no workspace).
     */
    broker?: ConnectionBroker;
    /** The connection this chat is bound to (the one `db` belongs to). */
    connectionId?: string;
    /**
     * The policy gate for changes, bound to this turn by the handler. Absent (JSON-protocol tests, the
     * eval harness): no tool that changes anything is offered.
     */
    authorize?: Authorize;
    /**
     * Some offered connection can be written to under the user's access settings, and the action mode
     * is not read-only. It only decides whether a writing tool is described to the model; every call
     * is judged again by `authorize`.
     */
    writeEnabled?: boolean;
    /**
     * The same for remote hosts and clusters: the action mode is not read-only, a gate exists, and some offered
     * host (cluster) has read-write access. Decides whether `kube_write` and `kube_exec` are described.
     */
    remoteWriteEnabled?: Readonly<Record<RemoteKindId, boolean>>;
    /**
     * Show validated answer blocks in the window and, when some are interactive (choice, confirm, form),
     * wait for the user's answers. Absent (JSON-protocol tests, the eval harness): `present` is not offered.
     */
    present?: (blocks: AIBlock[]) => Promise<PresentReply>;
    /** Tell the window the plan changed (live checklist). Absent: `update_plan` is not offered. */
    planUpdate?: (steps: AIPlanStep[]) => void;
    /** What this turn has shown, in order, with the answers; the turn returns it as `response.blocks`. */
    presented?: PresentedLog;
}
interface AgentTool {
    name: string;
    spec: LLMToolSpec;
    /** What the step list shows while the tool runs. An extension's tool sets it; core tools are named in the loop. */
    progressLabel?: string;
    /** Ends the turn: the loop returns the call to the caller instead of executing it. */
    terminal?: boolean;
    /** Overrides `terminal` for this turn (propose_actions only ends the turn when it cannot wait). */
    isTerminal?(ctx: AgentToolContext): boolean;
    /**
     * Check a call's arguments without running anything (propose_actions). The loop uses it where
     * the call ends the turn and so never reaches `execute`. `error` is for the model.
     */
    vet?(args: Record<string, unknown>): {
        actions: AppAction[];
        error?: string;
    };
    /** The action types propose_actions accepts this turn (the prompt only promises what can be done). */
    actionTypes?: readonly string[];
    /**
     * The call can wait for the user (a question card). The wait is theirs: it does not count against
     * the turn's time budget.
     */
    waitsForUser?: boolean;
    /** Whether the model is offered this tool this turn (policy, settings, connection). */
    available(ctx: AgentToolContext): boolean;
    execute(args: Record<string, unknown>, ctx: AgentToolContext): Promise<ToolResult>;
}

export { createAuthorizer as k, createConnectionBroker as l };
export type { AgentTool as A, BrokerConnection as B, ConnectionBroker as C, DbAccess as D, ExecuteCounts as E, LLMProvider as L, OfferedConnection as O, PresentReply as P, RemoteAccess as R, ToolResult as T, AgentToolContext as a, AuditEntry as b, AuditOutcome as c, Authorize as d, AuthorizeRequest as e, ConnectionKind as f, CreateRemoteAccessResult as g, LLMRequest as h, LLMResult as i, RemoteAccessFailure as j };
