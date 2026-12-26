import { expect, it } from 'vitest';
import type { HttpAsk } from '@ext/http/shared/send.types';
import { RunApprovals } from './runApprovals';

const ask = (more: Partial<HttpAsk> = {}): HttpAsk => ({
  origin: 'https://b.test',
  secrets: ['key'],
  sendsFiles: false,
  isRedirect: false,
  canRemember: true,
  ...more
});

it('holds a yes for what was named, and asks about anything more', () => {
  const approvals = new RunApprovals();
  expect(approvals.decide(ask())).toBeUndefined();
  approvals.note(ask(), { isAllowed: true });
  expect(approvals.decide(ask())).toBe(true);
  expect(approvals.decide(ask({ isRedirect: true }))).toBe(true);
  expect(approvals.decide(ask({ origin: 'https://c.test' }))).toBeUndefined();
  expect(approvals.decide(ask({ secrets: ['key', 'other'] }))).toBeUndefined();
  expect(approvals.decide(ask({ sendsFiles: true }))).toBeUndefined();
  approvals.note(ask({ secrets: ['other'], sendsFiles: true }), { isAllowed: true });
  expect(approvals.decide(ask({ secrets: ['key', 'other'], sendsFiles: true }))).toBe(true);
});

it('holds a no for the whole address', () => {
  const approvals = new RunApprovals();
  approvals.note(ask(), { isAllowed: false });
  expect(approvals.decide(ask({ secrets: ['other'] }))).toBe(false);
});

it('never takes one masked address for another', () => {
  const approvals = new RunApprovals();
  const masked = ask({ origin: 'https://••••.test', canRemember: false });
  approvals.note(masked, { isAllowed: true });
  expect(approvals.decide(masked)).toBeUndefined();
});
