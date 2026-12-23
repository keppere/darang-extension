import { a as AgentToolContext, e as AuthorizeRequest, T as ToolResult, c as AuditOutcome, B as BrokerConnection, f as ConnectionKind } from '../../chunks/types-Bu3x8roo.js';
export { A as AgentTool, g as CreateRemoteAccessResult, j as RemoteAccessFailure } from '../../chunks/types-Bu3x8roo.js';
import { AIDataPolicy } from '@shared/types/ai.types.js';
import { RemoteKindId } from '@host/shared/kinds/core';
import { RemoteKindWords } from '@host/shared/remoteKinds';
export { redactSecrets } from '@shared/ai/redact';
export { assessShellCommand, isSensitivePath } from '@shared/ai/policy/shell';
import '@shared/utils/aiDataPolicy';
import '@shared/types/query.types.js';
import '@shared/types/connection.types';
import '@shared/types/ai.types';
import '@shared/ai/policy/gate';
import '@shared/ai/blocks';
import '@host/main/ai';

declare const obj: (properties: Record<string, unknown>, required?: string[]) => {
    required?: string[] | undefined;
    type: string;
    properties: Record<string, unknown>;
};
declare const toolError: (content: string, summary?: string) => ToolResult;
declare const str: (v: unknown) => string;
/** A positive whole number from a model's argument, or undefined. */
declare const posInt: (v: unknown) => number | undefined;
declare const plural: (n: number, word: string) => string;
/** A name or value as one short line (a name with a line break must not fake a second row). */
declare const oneLine: (text: unknown, max?: number) => string;
/** The `connection` argument every host and cluster tool takes. */
declare const connectionProperty: (kind: RemoteKindId, words: RemoteKindWords) => {
    connection: {
        type: string;
        description: string;
    };
};
/** Whether the broker offers at least one connection of this kind. */
declare const kindOffered: (ctx: AgentToolContext, kind: ConnectionKind) => boolean;
/** Where a result came from, as a first line. */
declare const sourceLine: (conn: BrokerConnection, extra?: string) => string;
declare const withSource: (source: string, content: string) => string;
/** The tool error for a content read the connection's data policy does not allow. */
declare function blockedByPolicy(tool: string, conn: BrokerConnection, policy: AIDataPolicy, what: string, metadataHint: string): ToolResult;
/** Redact, then cap: what a content result may hold. */
declare function shape(text: string, policy: AIDataPolicy, opts: {
    keep: 'head' | 'tail';
    requestedBytes?: number;
    more: string;
}): {
    text: string;
    note?: string;
};
/**
 * Run a content read (or a command, with its own `tier`) through the gate as an audited call: `authorize` records it (tier `read` is allowed
 * unless the user turned the assistant off for this connection), and the outcome completes the row. The
 * audit holds the operation, never what came back.
 */
declare function auditedRead(ctx: AgentToolContext, request: Pick<AuthorizeRequest, 'kind' | 'connectionId' | 'tool' | 'operation' | 'summary'> & {
    tier?: AuthorizeRequest['tier'];
    targetReadOnly?: boolean;
}, run: (gate: {
    /** The user approved this exact call: only then may a typed name or a production confirmation be supplied. */
    approved: boolean;
}) => Promise<{
    result: ToolResult;
    detail?: string;
    outcome?: AuditOutcome;
}>, mapError: (err: unknown) => ToolResult): Promise<ToolResult>;
declare function inOrder<T>(ctx: AgentToolContext, job: () => Promise<T>): Promise<T>;

/** `value` cut to a whole number within `min..max`; `fallback` (as given, not clamped) when the caller gave none or a non-finite one. */
declare function clampOr(value: number | undefined, fallback: number, min: number, max: number): number;

/** Cut `text` to at most `maxBytes` of UTF-8 from its start or its end, never in the middle of a character. */
declare function truncateUtf8(text: string, maxBytes: number, from: 'start' | 'end'): string;

export { AgentToolContext, BrokerConnection, ToolResult, auditedRead, blockedByPolicy, clampOr, connectionProperty, inOrder, kindOffered, obj, oneLine, plural, posInt, shape, sourceLine, str, toolError, truncateUtf8, withSource };
