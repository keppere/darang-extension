import type { HttpEnvironmentChange, NewSecrets, ProjectLink } from '../shared/environmentSummary';
import type { HttpHistoryFilter } from '../shared/history.types';
import type { HttpAnswer, HttpBodyView, HttpSendRequest } from '../shared/send.types';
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
  send: (request: HttpSendRequest) => extensionInvoke('http:send', request),
  answer: (answer: HttpAnswer) => extensionInvoke('http:answer', answer),
  /** Of a send or a sign-in. */
  cancel: (sendId: string) => extensionInvoke('http:cancel', { sendId }),
  openBodyView: (replyId: string, view: HttpBodyView) =>
    extensionInvoke('http:open-body-view', { replyId, view }),
  /** `bodyId` is a reply's id or that of a view opened on it, here and in the next two. */
  indexBody: (bodyId: string, from: number) =>
    extensionInvoke('http:index-body', { replyId: bodyId, from }),
  searchBody: (bodyId: string, from: number, query: string) =>
    extensionInvoke('http:search-body', { replyId: bodyId, from, query }),
  readBody: (bodyId: string, start: number, length: number) =>
    extensionInvoke('http:read-body', { replyId: bodyId, start, length }),
  readImage: (replyId: string) => extensionInvoke('http:read-image', { replyId }),
  saveBody: (replyId: string, suggestedName: string) =>
    extensionInvoke('http:save-body', { replyId, suggestedName }),
  listCookies: (environmentId: string) => extensionInvoke('http:cookies-list', { environmentId }),
  revealCookie: (environmentId: string, cookieId: string) =>
    extensionInvoke('http:cookie-reveal', { environmentId, cookieId }),
  /** All of them without a `cookieId`. */
  removeCookies: (environmentId: string, cookieId?: string) =>
    extensionInvoke('http:cookies-remove', { environmentId, cookieId }),
  listHistory: (filter: HttpHistoryFilter) => extensionInvoke('http:history-list', filter),
  readHistory: (id: string) => extensionInvoke('http:history-get', { id }),
  clearHistory: (collectionId?: string) => extensionInvoke('http:history-clear', { collectionId }),
  discard: (replyIds: string[]) => extensionInvoke('http:discard', { replyIds })
};
