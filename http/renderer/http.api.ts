import type { HttpEnvironmentChange, NewSecrets, ProjectLink } from '../shared/environmentSummary';
import type { HttpRowsRequest } from '../shared/blocks/rows.types';
import type { FolderPlanRequest } from '../shared/folder/folder.types';
import type { HttpLiveMessage } from '../shared/live.types';
import type { HttpHistoryFilter } from '../shared/history.types';
import type {
  HttpAnswer,
  HttpBodyView,
  HttpSendRequest,
  HttpSignInRequest,
  HttpSignInTarget
} from '../shared/send.types';
import type {
  DatabaseQuery,
  HttpRunAnswer,
  HttpRunExportFormat,
  HttpRunStart
} from '../shared/run/run.types';
import type { MockSettings, MockStart } from '../shared/mock/mock.types';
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
  /** Which of these scripts may run on this device. */
  checkScripts: (texts: string[]) => extensionInvoke('http:scripts-check', { texts }),
  /** Only for what the user typed here, or read and agreed to. */
  allowScripts: (texts: string[]) => extensionInvoke('http:scripts-allow', { texts }),
  /** For a widget. */
  readRows: (request: HttpRowsRequest) => extensionInvoke('http:read-rows', request),
  answer: (answer: HttpAnswer) => extensionInvoke('http:answer', answer),
  /** Of a send or a sign-in. */
  cancel: (sendId: string) => extensionInvoke('http:cancel', { sendId }),
  /** The log of a live connection, from an entry on. */
  readLive: (liveId: string, from: number) => extensionInvoke('http:live-read', { liveId, from }),
  readLiveText: (liveId: string, entryId: number) =>
    extensionInvoke('http:live-text', { liveId, entryId }),
  sendLive: (message: HttpLiveMessage) => extensionInvoke('http:live-send', message),
  stopLive: (liveId: string) => extensionInvoke('http:live-stop', { liveId }),
  openBodyView: (replyId: string, view: HttpBodyView) =>
    extensionInvoke('http:open-body-view', { replyId, view }),
  /** Of the first list without a `path`. */
  readTable: (replyId: string, path?: string) =>
    extensionInvoke('http:read-table', { replyId, path }),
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
  listCaptured: (environmentId: string) => extensionInvoke('http:captured-list', { environmentId }),
  revealCaptured: (environmentId: string, name: string) =>
    extensionInvoke('http:captured-reveal', { environmentId, name }),
  /** All of them without a `name`. */
  removeCaptured: (environmentId: string, name?: string) =>
    extensionInvoke('http:captured-remove', { environmentId, name }),
  listHistory: (filter: HttpHistoryFilter) => extensionInvoke('http:history-list', filter),
  readHistory: (id: string) => extensionInvoke('http:history-get', { id }),
  clearHistory: (collectionId?: string) => extensionInvoke('http:history-clear', { collectionId }),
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
  copyCurlWithValues: (request: CopyCurlRequest) => extensionInvoke('http:copy-curl', request),
  pickRunData: () => extensionInvoke('http:run-pick-data'),
  queryRunData: (query: DatabaseQuery) => extensionInvoke('http:run-query-data', query),
  forgetRunData: (dataId: string) => extensionInvoke('http:run-forget-data', { dataId }),
  startRun: (start: HttpRunStart) => extensionInvoke('http:run-start', start),
  /** The report from the entry at `from`, or nothing when it is gone. */
  readRun: (runId: string, from: number) => extensionInvoke('http:run-read', { runId, from }),
  answerRun: (answer: HttpRunAnswer) => extensionInvoke('http:run-answer', answer),
  cancelRun: (runId: string) => extensionInvoke('http:run-cancel', { runId }),
  discardRun: (runId: string) => extensionInvoke('http:run-discard', { runId }),
  findRun: (collectionId: string, folderId?: string) =>
    extensionInvoke('http:run-find', { collectionId, folderId }),
  readRunReply: (runId: string, entry: number) =>
    extensionInvoke('http:run-reply', { runId, entry }),
  exportRun: (runId: string, format: HttpRunExportFormat) =>
    extensionInvoke('http:run-export', { runId, format }),
  listFolderLinks: () => extensionInvoke('http:folder-links'),
  /** Main asks for the folder. */
  pickFolder: () => extensionInvoke('http:folder-pick'),
  connectFolder: (pickId: string, collectionId: string) =>
    extensionInvoke('http:folder-connect', { pickId, collectionId }),
  disconnectFolder: (collectionId: string) =>
    extensionInvoke('http:folder-disconnect', { collectionId }),
  planFolder: (request: FolderPlanRequest) => extensionInvoke('http:folder-plan', request),
  writeFolder: (planId: string, acceptedSecrets: string[]) =>
    extensionInvoke('http:folder-write', { planId, acceptedSecrets }),
  takeFolder: (planId: string) => extensionInvoke('http:folder-take', { planId }),
  /** The collection a read ended in was saved. */
  folderTaken: (planId: string, collectionId: string) =>
    extensionInvoke('http:folder-taken', { planId, collectionId }),
  startMock: (start: MockStart) => extensionInvoke('http:mock-start', start),
  updateMock: (collectionId: string, settings: MockSettings) =>
    extensionInvoke('http:mock-update', { collectionId, ...settings }),
  /** Resolves once its port is free. */
  stopMock: (collectionId: string) => extensionInvoke('http:mock-stop', { collectionId }),
  mockStatus: (collectionId: string) => extensionInvoke('http:mock-status', { collectionId })
};
