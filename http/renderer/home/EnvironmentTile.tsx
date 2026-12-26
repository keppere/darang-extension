import { useState, type MouseEvent } from 'react';
import { Globe, MoreHorizontal } from 'lucide-react';
import type { DbEnvironment } from '@shared/types/connection.types';
import { errorMessage } from '@shared/utils/errors';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { workspaceMenuItems } from '@host/renderer/homeResources';
import { Button, ContextMenu, type MenuItem } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/uiState';
import { editEnvironment, environmentManageItems } from '../environmentMenu';
import { useEnvironmentsStore } from '../environments.store';

const BADGES: Record<DbEnvironment, { short: string; label: string }> = {
  development: { short: 'DEV', label: 'Development' },
  staging: { short: 'STG', label: 'Staging' },
  production: { short: 'PROD', label: 'Production' }
};

function menuOf({ id, problem, projects }: HttpEnvironmentSummary): MenuItem[] {
  // Saving one that cannot be read would wipe what it holds.
  if (problem) return environmentManageItems(id);
  const workspaceItems = workspaceMenuItems(projects, async next => {
    try {
      await useEnvironmentsStore.getState().setProjects(id, next);
    } catch (err) {
      await hostDialogs.alert({
        title: 'Could not update the environment',
        message: errorMessage(err)
      });
    }
  });
  return [
    ...workspaceItems,
    ...(workspaceItems.length > 0 ? [{ divider: true }] : []),
    ...environmentManageItems(id)
  ];
}

/** A saved environment on Home. A click opens its dialog: there is nothing to connect to. */
export function EnvironmentTile({ environment }: { environment: HttpEnvironmentSummary }) {
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const { id, name, baseUrl, problem } = environment;
  const tag = environment.environment ?? 'development';
  const openMenu = (event: MouseEvent, x: number, y: number) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x, y });
  };
  return (
    <div
      data-testid="http-home-environment"
      className="border-border bg-bg-surface hover:bg-bg-hover relative flex items-center rounded-lg border"
      onContextMenu={event => openMenu(event, event.clientX, event.clientY)}
    >
      <Button
        variant="ghost"
        className="h-auto! min-w-0 flex-1 justify-start! gap-2.5! px-3! py-2.5! text-left"
        aria-label={`Environment ${name}, ${BADGES[tag].label}`}
        onClick={event => {
          event.stopPropagation();
          void editEnvironment(id);
        }}
      >
        <Globe size={16} className="text-text-muted shrink-0" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-text-primary truncate text-[13px] font-medium">{name}</span>
          <span className="text-text-muted truncate font-mono text-[11px]">
            {problem ? 'Cannot be read now' : baseUrl || 'No base URL'}
          </span>
        </span>
        <span
          title={BADGES[tag].label}
          className="shrink-0 rounded px-1.5 py-0.5 text-[10px] leading-none font-bold tracking-wide"
          style={{
            color: `var(--color-env-${tag})`,
            backgroundColor: `var(--color-env-${tag}-bg)`
          }}
        >
          {BADGES[tag].short}
        </span>
      </Button>
      <Button
        variant="icon"
        size="sm"
        className="mr-1.5"
        title="More options"
        aria-label={`More options for ${name}`}
        onClick={event => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          openMenu(event, left, bottom + 4);
        }}
      >
        <MoreHorizontal size={14} />
      </Button>
      {menu && (
        <ContextMenu {...menu} items={menuOf(environment)} onClose={() => setMenu(undefined)} />
      )}
    </div>
  );
}
