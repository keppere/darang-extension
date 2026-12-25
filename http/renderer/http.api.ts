import type { HttpEnvironmentChange, ProjectLink } from '../shared/environmentSummary';
import { extensionInvoke } from '@host/renderer/ipc';

export const httpApi = {
  listEnvironments: () => extensionInvoke('http:env-list'),
  saveEnvironment: (change: HttpEnvironmentChange) => extensionInvoke('http:env-save', change),
  testEnvironment: (change: HttpEnvironmentChange) => extensionInvoke('http:env-test', change),
  /** For the environment being edited. */
  pickFile: () => extensionInvoke('http:pick-file', {}),
  setEnvironmentProjects: (id: string, projects: ProjectLink[]) =>
    extensionInvoke('http:env-set-projects', { id, projects }),
  removeEnvironment: (id: string) => extensionInvoke('http:env-delete', { id })
};
