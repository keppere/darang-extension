import { releaseBefore, type FitRule } from '@host/main/backup';

export const PG_FIT_RULES: readonly FitRule[] = [
  {
    feature: 'COMPRESSION column options (PostgreSQL 14)',
    uses: /\bCOMPRESSION\b/,
    kinds: ['table'],
    missingOn: t => releaseBefore(t, 14)
  },
  {
    feature: 'NULLS NOT DISTINCT (PostgreSQL 15)',
    uses: /NULLS NOT DISTINCT/i,
    missingOn: t => releaseBefore(t, 15)
  },
  {
    feature: 'security_invoker views (PostgreSQL 15)',
    uses: /security_invoker/i,
    kinds: ['view'],
    missingOn: t => releaseBefore(t, 15)
  },
  {
    feature: 'virtual generated columns (PostgreSQL 18)',
    uses: /GENERATED ALWAYS AS \([\s\S]*?\) VIRTUAL/i,
    kinds: ['table'],
    missingOn: t => releaseBefore(t, 18)
  }
];
