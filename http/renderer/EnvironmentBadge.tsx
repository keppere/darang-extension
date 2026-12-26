import type { DbEnvironment } from '@shared/types/connection.types';

export const ENVIRONMENT_BADGES: Record<DbEnvironment, { short: string; label: string }> = {
  development: { short: 'DEV', label: 'Development' },
  staging: { short: 'STG', label: 'Staging' },
  production: { short: 'PROD', label: 'Production' }
};

export function EnvironmentBadge({ tag, title }: { tag: DbEnvironment; title?: string }) {
  const { short, label } = ENVIRONMENT_BADGES[tag];
  return (
    <span
      title={title ?? label}
      className="shrink-0 rounded px-1.5 py-0.5 text-[10px] leading-none font-bold tracking-wide"
      style={{ color: `var(--color-env-${tag})`, backgroundColor: `var(--color-env-${tag}-bg)` }}
    >
      {short}
    </span>
  );
}
