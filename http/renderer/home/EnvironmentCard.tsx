import { Globe } from 'lucide-react';
import { errorMessage } from '@shared/utils/errors';
import type { MenuItem } from '@host/renderer/ui';
import { ResourceCard, workspaceMenuItems, type UsedAt } from '@host/renderer/homeResources';
import { hostDialogs } from '@host/renderer/uiState';
import { editEnvironment, environmentManageItems } from '../environmentMenu';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';

/** A saved environment on Home. Nothing once it is deleted. */
export function EnvironmentCard({ id, lastOpenedAt, now }: { id: string } & UsedAt) {
  const environment = useEnvironmentsStore(s => findEnvironment(s.environments, id));
  if (!environment) return null;

  const getMenuItems = (): MenuItem[] => {
    // Saving one that cannot be read would wipe what it holds.
    if (environment.problem) return environmentManageItems(id);
    const workspaceItems = workspaceMenuItems(environment.projects, async projects => {
      try {
        await useEnvironmentsStore.getState().setProjects(id, projects);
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
  };

  return (
    <ResourceCard
      icon={<Globe size={18} />}
      name={environment.name}
      subtitle={environment.baseUrl || 'HTTP environment'}
      kind="http"
      kindLabel="HTTP environment"
      environment={environment.environment}
      color={environment.color}
      status="disconnected"
      lastOpenedAt={lastOpenedAt}
      now={now}
      onOpen={() => void editEnvironment(id)}
      getMenuItems={getMenuItems}
    />
  );
}
