import { errorMessage } from '@shared/utils/errors';
import type { MenuItem } from '@host/renderer/ui';
import { editSavedConnection, hostDialogs } from '@host/renderer/uiState';
import { findEnvironment, useEnvironmentsStore } from './environments.store';
import { openImport } from './transfer/import.store';

const PROBLEM_TEXT = {
  locked: 'Your master secret key does not open it. Unlock it in Settings, then try again.',
  unreadable: 'It was saved by a later version of Darang. Update Darang to use it.'
} as const;

/** Opens the connection dialog on a saved environment, or says why it cannot. */
export async function editEnvironment(id: string): Promise<void> {
  const environment = findEnvironment(useEnvironmentsStore.getState().environments, id);
  if (!environment) return;
  if (environment.problem) {
    await hostDialogs.alert({
      title: `Could not open ${environment.name}`,
      message: PROBLEM_TEXT[environment.problem]
    });
    return;
  }
  editSavedConnection(id);
}

/** Deletes a saved environment after confirming. */
export async function deleteEnvironment(id: string): Promise<void> {
  const environment = findEnvironment(useEnvironmentsStore.getState().environments, id);
  if (!environment) return;
  const isConfirmed = await hostDialogs.confirm({
    title: `Delete ${environment.name}?`,
    message:
      'The environment and its secrets are removed from this device and your other devices, and the requests sent with it from the history.',
    confirmText: 'Delete',
    isDangerous: true
  });
  if (!isConfirmed) return;
  try {
    await useEnvironmentsStore.getState().remove(id);
  } catch (err) {
    await hostDialogs.alert({
      title: 'Could not delete the environment',
      message: errorMessage(err)
    });
  }
}

export function environmentManageItems(id: string): MenuItem[] {
  return [
    { label: 'Edit environment…', offline: true, onClick: () => void editEnvironment(id) },
    { label: 'Import…', offline: true, onClick: () => openImport({ environmentId: id }) },
    { divider: true },
    {
      label: 'Delete environment…',
      offline: true,
      danger: true,
      onClick: () => void deleteEnvironment(id)
    }
  ];
}
