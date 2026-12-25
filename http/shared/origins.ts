import { isLoopbackHost } from '@shared/utils/localConnection';
import type { HttpEnvironment } from './environment';
import { fillUrl } from './fillUrl';
import { createVariableScope } from './variables';

/** Scheme, host and port of an `http` or `https` URL. */
export function originOf(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  const { protocol, origin } = new URL(url);
  return protocol === 'http:' || protocol === 'https:' ? origin : undefined;
}

/** Where an environment's base URL leads, or `undefined` when it has none that can be used. */
export function baseOriginOf(
  environment: Pick<HttpEnvironment, 'baseUrl' | 'variables' | 'secrets'>
): string | undefined {
  const base = fillUrl('{{baseUrl}}', [], createVariableScope({ environment }));
  return base.ok ? base.value.origin : undefined;
}

/**
 * The origins an environment's secrets may go to. The base URL is filled in from the environment alone: a collection or
 * a row that could supply part of it would choose where the secrets go. It is read as requests read it, so what cannot
 * open their URL allows nothing.
 */
export function allowedOriginsOf(
  environment: Pick<HttpEnvironment, 'baseUrl' | 'variables' | 'secrets' | 'allowedOrigins'>
): Set<string> {
  const origins = new Set<string>();
  const base = baseOriginOf(environment);
  if (base) origins.add(base);
  for (const entry of environment.allowedOrigins) {
    const origin = originOf(entry.trim());
    if (origin) origins.add(origin);
  }
  return origins;
}

/** The user's answer for one send. An answer to remember is added to the environment's `allowedOrigins` instead. */
export interface OriginApproval {
  origin: string;
  secrets: readonly string[];
  /** The body's files may go there too. Asked only when a redirect would send them on. */
  includesFiles?: boolean;
}

export interface OriginTrust {
  allowedOrigins: ReadonlySet<string>;
  approvals?: readonly OriginApproval[];
}

/** Which of these secrets the user has yet to approve for `origin`. Nothing may be sent while there is one. */
export function secretsToApprove(
  origin: string,
  secrets: readonly string[],
  { allowedOrigins, approvals = [] }: OriginTrust
): string[] {
  if (allowedOrigins.has(origin)) return [];
  const approved = new Set(
    approvals.filter(approval => approval.origin === origin).flatMap(approval => approval.secrets)
  );
  return secrets.filter(name => !approved.has(name));
}

export function filesNeedApproval(
  origin: string,
  { allowedOrigins, approvals = [] }: OriginTrust
): boolean {
  return (
    !allowedOrigins.has(origin) &&
    !approvals.some(approval => approval.origin === origin && approval.includesFiles)
  );
}

/**
 * Whether a sign-in address may go to the system browser. It can come from someone else's collection, and `file:` or a
 * program's own scheme would open more than a web page.
 */
export function isSafeSignInAddress(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname, username, password } = new URL(address);
  if (username !== '' || password !== '') return false;
  return protocol === 'https:' || (protocol === 'http:' && isLoopbackHost(hostname));
}
