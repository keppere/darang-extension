import { create } from 'zustand';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import type {
  HttpField,
  HttpRequestTemplate,
  HttpScripts
} from '@ext/http/shared/collection.types';
import { CODE_TARGETS, type CodeTarget } from '@ext/http/shared/codegen';
import type { RequestRef } from '../request/sends.store';
import { standaloneRequest } from './exportRequest';

const STORAGE_KEY = 'darang:http:code-target';
const log = rootLog.child('http-code');

export interface RequestCodeSession {
  readonly name: string;
  /** The request as it was when the window was opened. */
  readonly request: HttpRequestTemplate;
  /** The code does not run them, and says so. */
  readonly scripts?: HttpScripts;
  /** Of the request, which the code has only the names of. */
  readonly values?: readonly HttpField[];
}

interface RequestCodeState {
  session?: RequestCodeSession;
  target: CodeTarget;
}

function storedTarget(): CodeTarget {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return CODE_TARGETS.find(({ id }) => id === stored)?.id ?? CODE_TARGETS[0].id;
  } catch (err) {
    log.warn('A stored setting could not be read', { reason: errorMessage(err) });
    return CODE_TARGETS[0].id;
  }
}

export const useRequestCodeStore = create<RequestCodeState>(() => ({ target: storedTarget() }));

export function openRequestCode(ref: RequestRef): void {
  const found = standaloneRequest(ref);
  if (!found) return;
  const { name, request, scripts, values } = found;
  useRequestCodeStore.setState({ session: { name, request, scripts, values } });
}

export const closeRequestCode = (): void => useRequestCodeStore.setState({ session: undefined });

/** Kept on this device: people write in the same language tomorrow. */
export function chooseCodeTarget(target: CodeTarget): void {
  useRequestCodeStore.setState({ target });
  try {
    localStorage.setItem(STORAGE_KEY, target);
  } catch (err) {
    log.warn('A setting could not be stored', { reason: errorMessage(err) });
  }
}
