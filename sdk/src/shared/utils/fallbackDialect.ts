import type { DialectId } from '../types/connection.types';

/**
 * The dialect SQL is read and written in when there is no connection to ask (one was deleted, or a tab never had one):
 * the core ANSI profile (`core/dialects/ansi/`, `ANSI_DIALECT_ID`), which no pack registers.
 */
export const FALLBACK_DIALECT: DialectId = 'ansi';
