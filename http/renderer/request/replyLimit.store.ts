import { create } from 'zustand';
import { log as rootLog } from '@host/renderer/log';
import { DEFAULT_REPLY_BYTES } from '@ext/http/shared/replyLimit';
import { errorMessage } from '@shared/utils/errors';

const STORAGE_KEY = 'darang:http:reply-limit';
const MB = 1024 * 1024;
export const REPLY_LIMITS: readonly number[] = [
  10 * MB,
  50 * MB,
  DEFAULT_REPLY_BYTES,
  500 * MB,
  1024 * MB
];

const log = rootLog.child('http-settings');

function load(): number {
  try {
    const stored = Number(localStorage.getItem(STORAGE_KEY));
    return REPLY_LIMITS.includes(stored) ? stored : DEFAULT_REPLY_BYTES;
  } catch (err) {
    log.warn('A stored setting could not be read', { reason: errorMessage(err) });
    return DEFAULT_REPLY_BYTES;
  }
}

/** How much of a reply's body is kept, on this device. */
export const useReplyLimitStore = create<{ bytes: number }>(() => ({ bytes: load() }));

export const getReplyLimit = (): number => useReplyLimitStore.getState().bytes;

export function setReplyLimit(bytes: number): void {
  useReplyLimitStore.setState({ bytes });
  try {
    localStorage.setItem(STORAGE_KEY, String(bytes));
  } catch (err) {
    log.warn('A setting could not be stored', { reason: errorMessage(err) });
  }
}
