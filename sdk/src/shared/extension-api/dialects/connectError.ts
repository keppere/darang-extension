import type { TestStepId } from '@shared/types/connectionTest.types';

/** Structured error details passed to a dialect's connect-error classifier. */
export interface ConnectErrorContext {
  readonly code?: string;
  readonly message: string;
  readonly status?: number;
}

/**
 * Classifies a dialect-specific connect/test error onto the staged test step it failed at,
 * or returns undefined to fall back to the host's generic network/TLS/HTTP classifiers.
 */
export type ConnectErrorClassifier = (ctx: ConnectErrorContext) => TestStepId | undefined;
