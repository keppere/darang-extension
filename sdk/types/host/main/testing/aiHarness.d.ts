import { AIToolDomain, AIDataPolicy, AIProviderConnection, AIAppContext, AppAction, AIActionOutcome, AIAppReadRequest, AIAppReadReply, AIThinkingStep, AIContextUsage, AISettings, AIChatResult } from '@shared/types/ai.types.js';
import { d as Authorize, b as AuditEntry, R as RemoteAccess, O as OfferedConnection, C as ConnectionBroker, e as AuthorizeRequest, E as ExecuteCounts, D as DbAccess, i as LLMResult, h as LLMRequest, L as LLMProvider, P as PresentReply } from '../../../chunks/types-Bu3x8roo.js';
import { AgentToolContext, AgentTool, BrokerConnection } from '../aiTools.js';
export { k as createAuthorizer, l as createConnectionBroker } from '../../../chunks/types-Bu3x8roo.js';
import * as vitest from 'vitest';
import { vi } from 'vitest';
import * as _vitest_spy from '@vitest/spy';
import { RemoteKindId } from '@host/shared/kinds/core';
import { AIConnectionAccess, AIActionMode, AIApprovalRequest, AIApprovalResult, AIDataPolicy as AIDataPolicy$1, AIProvider } from '@shared/types/ai.types';
import { DbEnvironment, DialectId } from '@shared/types/connection.types';
import { AIBlock, AIPlanStep } from '@shared/ai/blocks';
export { registerAiTools, registerRemoteAccess } from '@host/main/ai';
import '@shared/utils/aiDataPolicy';
import '@shared/types/query.types.js';
import '@shared/ai/policy/gate';

/** The tools for this turn, in the order they are described to the model. */
declare function agentTools(ctx: AgentToolContext, enabledToolDomains: Partial<Record<AIToolDomain, boolean>> | undefined): AgentTool[];

interface SystemPromptOptions {
    toolMode: 'native' | 'json';
    dialect?: string;
    policy: AIDataPolicy;
    tools: AgentTool[];
    /** How much to spell out: `compact` is for small or unknown models. */
    tier?: 'frontier' | 'standard' | 'compact';
}
declare function buildAgentSystemPrompt(opts: SystemPromptOptions): string;

/**
 * The `<connections>` block: what else the model can reach (databases, remote hosts, clusters), the chat's own
 * database marked `primary`. Shown when there is a choice, or when there is anything but databases.
 */
declare function buildConnectionsBlock(connections: BrokerConnection[] | undefined): string;

interface RemoteWorldOptions {
    /** The data policy of the host and the cluster (by id). Absent: metadata only. */
    policies?: Record<string, AIDataPolicy$1>;
    /** The host's access ("h1"), handed out for the `ssh` kind. */
    ssh?: RemoteAccess;
    /** The cluster's access ("k1"), handed out for the `kubernetes` kind. */
    kube?: RemoteAccess;
    offered?: OfferedConnection[];
    hosts?: boolean;
    clusters?: boolean;
    /** The gate: default allows everything and records. */
    authorize?: Authorize;
    remoteWriteEnabled?: Readonly<Record<RemoteKindId, boolean>>;
    openRemote?: ReturnType<typeof vi.fn>;
}
/** A broker offering one host ("h1", web-1) and one cluster ("k1", prod-cluster), and a context to call tools with. */
declare function remoteWorld(options?: RemoteWorldOptions): {
    ssh: RemoteAccess;
    kube: RemoteAccess;
    broker: ConnectionBroker;
    ctx: (over?: Partial<AgentToolContext>) => AgentToolContext;
    asked: AuthorizeRequest[];
    finished: {
        outcome: string;
        detail?: string;
    }[];
    openRemote: vitest.Mock<_vitest_spy.Procedure | _vitest_spy.Constructable>;
};
/** The real gate over in-memory settings: what a host or cluster needs to be allowed, asked or refused. */
declare function realGate(opts?: {
    access?: AIConnectionAccess;
    mode?: AIActionMode;
    environment?: DbEnvironment;
    name?: string;
    answer?: (req: AIApprovalRequest) => AIApprovalResult | 'unavailable';
}): {
    authorize: Authorize;
    asked: AIApprovalRequest[];
    rows: (AuditEntry & {
        id: string;
    })[];
};

type Step = Partial<LLMResult> | ((req: LLMRequest, n: number) => Partial<LLMResult> | Promise<Partial<LLMResult>>);
interface ScriptedProvider extends LLMProvider {
    /** Every request the loop sent, in order (messages are snapshotted). */
    requests: LLMRequest[];
}
/** A provider that answers each request with the next scripted step. */
declare function scriptedProvider(script: Step[], kind?: LLMProvider['kind']): ScriptedProvider;
declare const call: (name: string, args?: Record<string, unknown>, id?: string) => {
    id: string;
    name: string;
    arguments: Record<string, unknown>;
};
interface FakeDb extends DbAccess {
    ran: {
        sql: string;
        maxRows: number;
    }[];
    explained: string[];
    /** Every script `execute` was given, in order. */
    executed: string[];
}
declare function fakeDb(opts?: {
    dialect?: DialectId;
    rows?: Record<string, unknown>[];
    runError?: Error;
    database?: string;
    tables?: string[];
    databases?: string[];
    explainError?: (sql: string) => Error | undefined;
    /** What `execute` reports (default: 3 rows affected, one statement). */
    executeCounts?: Partial<ExecuteCounts>;
    /** `execute` rejects with this. */
    executeError?: Error;
    /** `execute` waits for this before it answers (to test Stop). */
    executeGate?: Promise<void>;
}): FakeDb;
declare function toolContext(over?: Partial<AgentToolContext> & {
    db?: DbAccess;
}): AgentToolContext;

/**
 * `frontier` trusts the model with principles. `standard` adds a few explicit rules. `compact` is
 * for small or unknown models: numbered steps, fewer tools, a strict output shape.
 */
type ModelTier = 'frontier' | 'standard' | 'compact';
type ProfileSource = 'override' | 'detected' | 'builtin' | 'default';
interface ModelProfile {
    provider: AIProvider;
    model: string;
    /** Tokens the model accepts in one request (prompt + output). */
    contextWindow: number;
    /** Most tokens it will write in one reply. */
    maxOutput: number;
    /** Native tool calling is expected to work. The user's setting on the connection still wins. */
    nativeTools: boolean;
    /** Independent tool calls in one reply may run at the same time. */
    parallelTools: boolean;
    /** The provider caches a stable prompt prefix. */
    promptCaching: boolean;
    /** The model thinks before answering; thinking shares the output budget. */
    reasoning: boolean;
    tier: ModelTier;
    /** Where `contextWindow` came from. */
    source: ProfileSource;
}

interface ResolvedProvider {
    provider: LLMProvider;
    connection: AIProviderConnection;
    model: string;
    /** Whether the agent should use native tool calling or the JSON protocol for this model. */
    toolMode: 'native' | 'json';
    /** What the model can take and do: window, tier, tools. See `models/`. */
    profile?: ModelProfile;
}

interface ChatTurnRequest {
    messages: {
        role: 'user' | 'assistant';
        content: string;
        policy?: AIDataPolicy;
    }[];
    /** Table names as the renderer knows them (columns are fetched on demand). */
    schema?: {
        table: string;
    }[];
    dialect?: string;
    appContext?: AIAppContext;
    /** The database connection this chat is about. */
    connectionId?: string;
    database?: string;
    db?: DbAccess;
    /**
     * Reaches the other connections of the workspace. The turn releases it (closing the sessions it
     * opened) when it ends, whatever way it ends.
     */
    broker?: ConnectionBroker;
    /**
     * Makes the policy gate for changes for this turn, given the turn's cancel signal (the handler binds
     * the window, the user and the turn id). Omit it and no tool that changes anything is offered.
     */
    createAuthorize?: (signal?: AbortSignal) => Authorize;
    signal?: AbortSignal;
    /**
     * Hands proposed actions to the app and resolves when each has been run, declined or skipped.
     * Omit it and `propose_actions` simply ends the turn, as the JSON protocol does.
     */
    runClientActions?: (call: {
        message: string;
        actions: AppAction[];
    }, signal?: AbortSignal) => Promise<AIActionOutcome[]>;
    /** Asks the window about the app (open tabs, a tab's content). Omit it and the read tools are not offered. */
    readApp?: (request: AIAppReadRequest, signal?: AbortSignal) => Promise<AIAppReadReply>;
    /**
     * Shows validated blocks in the window and, when some are interactive, resolves with the user's
     * answers (or why there are none). Omit it and `present` is not offered.
     */
    present?: (blocks: AIBlock[], signal?: AbortSignal) => Promise<PresentReply>;
    /** Tells the window the plan changed. Omit it and `update_plan` is not offered. */
    planUpdate?: (steps: AIPlanStep[]) => void;
    onProgress?: (step: AIThinkingStep) => void;
    onText?: (delta: string) => void;
    /** How full the model's window is, after each request. For the context meter. */
    onContext?: (usage: AIContextUsage) => void;
}
interface ChatTurnDeps {
    settings: AISettings;
    resolveProvider?: (settings: AISettings) => ResolvedProvider;
    /** Remember that a model rejected tools, so the next turn starts in JSON mode. */
    onToolsUnsupported?: (connectionId: string, model: string) => void;
}
declare function runChatTurn(req: ChatTurnRequest, deps: ChatTurnDeps): Promise<AIChatResult>;

export { AuditEntry, Authorize, LLMProvider, agentTools, buildAgentSystemPrompt, buildConnectionsBlock, call, fakeDb, realGate, remoteWorld, runChatTurn, scriptedProvider, toolContext };
export type { ChatTurnRequest, ResolvedProvider };
