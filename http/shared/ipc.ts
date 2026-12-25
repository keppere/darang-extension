import type {
  HttpEnvironmentChange,
  HttpEnvironmentSummary,
  ProjectLink
} from './environmentSummary';

// The HTTP client's IPC, merged into the core contract. Every channel here starts with `http:`, the prefix the manifest
// declares.
declare module '@shared/types/ipc.types' {
  interface IpcChannels {
    /** Every saved environment, without secret values. */
    'http:env-list': { req: void; res: HttpEnvironmentSummary[] };
    /** Creates or changes an environment, and answers with its id. */
    'http:env-save': { req: HttpEnvironmentChange; res: { id: string } };
    'http:env-set-projects': { req: { id: string; projects: ProjectLink[] }; res: void };
    'http:env-delete': { req: { id: string }; res: void };
  }
}
