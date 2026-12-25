import type { HttpEnvironmentChange, NewSecrets, ProjectLink } from '../shared/environmentSummary';
import type {
  HttpAnswer,
  HttpSendRequest,
  HttpSignInRequest,
  HttpSignInTarget
} from '../shared/send.types';
import type { CopyCurlRequest } from '../shared/transfer/curlWithValues';
import type { StoredSecrets, StoreSecretsRequest } from '../shared/transfer/import.types';
import { extensionInvoke } from '@host/renderer/ipc';

export const httpApi = {
  listEnvironments: () => extensionInvoke('http:env-list'),
  saveEnvironment: (change: HttpEnvironmentChange) => extensionInvoke('http:env-save', change),
  testEnvironment: (change: HttpEnvironmentChange) => extensionInvoke('http:env-test', change),
  /** For the environment being edited. */
  pickFile: () => extensionInvoke('http:pick-file', {}),
  setEnvironmentProjects: (id: string, projects: ProjectLink[]) =>
    extensionInvoke('http:env-set-projects', { id, projects }),
  removeEnvironment: (id: string) => extensionInvoke('http:env-delete', { id }),
  addSecrets: (secrets: NewSecrets) => extensionInvoke('http:env-add-secrets', secrets),
  /** What a request would send, or what is wrong with it. Sends nothing. */
  preview: (request: Omit<HttpSendRequest, 'sendId'>) => extensionInvoke('http:preview', request),
  /** For the body of this request. */
  pickBodyFile: (requestId: string) => extensionInvoke('http:pick-file', { requestId }),
  startSignIn: (request: HttpSignInRequest) => extensionInvoke('http:oauth-start', request),
  answerSignIn: (answer: HttpAnswer) => extensionInvoke('http:oauth-answer', answer),
  signInStatus: (target: HttpSignInTarget) => extensionInvoke('http:oauth-status', target),
  forgetSignIn: (target: HttpSignInTarget) => extensionInvoke('http:oauth-clear', target),
  send: (request: HttpSendRequest) => extensionInvoke('http:send', request),
  answer: (answer: HttpAnswer) => extensionInvoke('http:answer', answer),
  /** Of a send or a sign-in. */
  cancel: (sendId: string) => extensionInvoke('http:cancel', { sendId }),
  discard: (replyIds: string[]) => extensionInvoke('http:discard', { replyIds }),
  /** Without a text, main asks for a file. */
  readImport: (text?: string) => extensionInvoke('http:import-read', { text }),
  storeImportSecrets: (request: StoreSecretsRequest) =>
    extensionInvoke('http:import-store', request),
  takeImport: (importId: string, names: StoredSecrets['names']) =>
    extensionInvoke('http:import-take', { importId, names }),
  forgetImport: (importId: string) => extensionInvoke('http:import-forget', { importId }),
  checkExport: (content: string) => extensionInvoke('http:export-check', { content }),
  saveExport: (content: string, name: string) =>
    extensionInvoke('http:export-save', { content, name }),
  copyCurlWithValues: (request: CopyCurlRequest) => extensionInvoke('http:copy-curl', request)
};
