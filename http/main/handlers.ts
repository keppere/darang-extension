import type { ExtensionIpc } from '@host/main/ipc';
// The `http:` channels this file registers, merged into IpcChannels.
import type {} from '../shared/ipc';
import {
  listEnvironments,
  removeEnvironment,
  saveEnvironment,
  setEnvironmentProjects
} from './environmentStore';

export function registerHttpHandlers({ handle }: ExtensionIpc): void {
  handle('http:env-list', () => listEnvironments());
  handle('http:env-save', change => saveEnvironment(change));
  handle('http:env-set-projects', ({ id, projects }) => setEnvironmentProjects(id, projects));
  handle('http:env-delete', ({ id }) => removeEnvironment(id));
}
