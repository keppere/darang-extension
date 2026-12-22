// ──────────────────────────────────────────────
// mssqlEntraAuth.ts — Microsoft Entra ID interactive token provider.
// Worker-side only; @azure/identity must never be imported from src/.
// ──────────────────────────────────────────────

import { InteractiveBrowserCredential } from '@azure/identity';
import type { InteractiveBrowserCredentialNodeOptions } from '@azure/identity';
import type { ConnectionConfig } from '@shared/types/connection.types';

export const ENTRA_AUTH_SCOPE = 'https://database.windows.net/.default';
export const MSSQL_ENTRA_AUTH_ERROR_CODE = 'MSSQL_ENTRA_AUTH';

/**
 * Maps Entra ID authentication failures to readable errors with code 'MSSQL_ENTRA_AUTH'.
 * Never logs or includes tokens or secrets in the error message.
 */
export function formatEntraAuthError(err: unknown): Error & { code: string } {
  const code = MSSQL_ENTRA_AUTH_ERROR_CODE;
  if (!err) {
    const error = new Error('Microsoft Entra ID authentication failed.') as Error & {
      code: string;
    };
    error.code = code;
    return error;
  }

  const rawMessage = (err as Error).message || String(err);
  const name = (err as Error).name || '';
  const lower = rawMessage.toLowerCase();

  let readableMessage: string;

  if (
    lower.includes('user canceled') ||
    lower.includes('user cancelled') ||
    lower.includes('user_cancelled') ||
    lower.includes('user_declined') ||
    lower.includes('closed the window') ||
    lower.includes('window was closed')
  ) {
    readableMessage = 'Microsoft Entra ID sign-in was cancelled or the browser window was closed.';
  } else if (lower.includes('timed out') || lower.includes('timeout')) {
    readableMessage = 'Microsoft Entra ID sign-in timed out waiting for browser completion.';
  } else if (
    lower.includes('consent_required') ||
    lower.includes('access_denied') ||
    lower.includes('aadsts65001') ||
    lower.includes('consent denied')
  ) {
    readableMessage =
      'Microsoft Entra ID authentication failed: consent was denied or interaction is required.';
  } else if (
    name === 'AuthenticationRequiredError' ||
    lower.includes('authenticationrequirederror')
  ) {
    readableMessage = 'Microsoft Entra ID interactive authentication is required.';
  } else {
    // Redact any JWT tokens or obvious credentials
    const sanitized = rawMessage.replace(
      /eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+/g,
      '[REDACTED]'
    );
    readableMessage = `Microsoft Entra ID authentication failed: ${sanitized}`;
  }

  const error = new Error(readableMessage) as Error & { code: string };
  error.code = code;
  return error;
}

/**
 * Manages InteractiveBrowserCredential for a single MSSQL adapter connection.
 * Concurrent callers during an in-flight interactive sign-in share the same promise
 * so only one system browser prompt is opened.
 */
export class MssqlEntraAuthProvider {
  private credential: InteractiveBrowserCredential | null = null;
  private inFlightPromise: Promise<string> | null = null;
  private disposed = false;

  constructor(config: ConnectionConfig) {
    const mssqlOpts = config.mssqlOptions;
    const opts: InteractiveBrowserCredentialNodeOptions = {};
    if (mssqlOpts?.tenantId?.trim()) {
      opts.tenantId = mssqlOpts.tenantId.trim();
    }
    if (mssqlOpts?.clientId?.trim()) {
      opts.clientId = mssqlOpts.clientId.trim();
    }
    // Deliberately no tokenCachePersistenceOptions: tokens are kept only in memory.
    // Default redirectUri uses loopback (http://localhost on a dynamically assigned port).
    this.credential = new InteractiveBrowserCredential(opts);
  }

  /**
   * Retrieves an access token for Azure SQL.
   * If a sign-in prompt is already in progress, concurrent callers await the same promise.
   * Library-level silent refresh is handled automatically by MSAL on subsequent calls.
   */
  async getAccessToken(): Promise<string> {
    if (this.disposed || !this.credential) {
      throw formatEntraAuthError(new Error('Entra token provider has been disposed.'));
    }

    if (this.inFlightPromise) {
      return this.inFlightPromise;
    }

    this.inFlightPromise = (async () => {
      try {
        if (!this.credential) {
          throw new Error('Entra token provider has been disposed.');
        }
        const tokenResponse = await this.credential.getToken(ENTRA_AUTH_SCOPE);
        if (!tokenResponse?.token) {
          throw new Error('No access token returned from Microsoft Entra ID.');
        }
        return tokenResponse.token;
      } catch (err) {
        throw formatEntraAuthError(err);
      } finally {
        this.inFlightPromise = null;
      }
    })();

    return this.inFlightPromise;
  }

  /**
   * Drops the credential and cancels/clears any cached in-flight promise.
   */
  dispose(): void {
    this.disposed = true;
    this.credential = null;
    this.inFlightPromise = null;
  }
}
