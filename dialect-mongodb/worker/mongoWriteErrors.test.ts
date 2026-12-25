import { MongoServerError } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { commitFailure, undoneFailure, writeFailure } from './mongoWriteErrors';

const refusal = (code: number, labels: string[] = []) =>
  new MongoServerError({
    message:
      'not authorized on shop to execute command { insert: "p", documents: [ { a: "s3cret" } ], lsid: { id: UUID("5") }, $db: "shop" }',
    code,
    errorLabels: labels
  });
const SAID =
  'Your user may not run insert on the database "shop". It needs a role that allows it, such as readWrite.';

describe('what became of a write', () => {
  it('repeats no command of a write that failed', () => {
    expect(writeFailure(refusal(13))).toEqual({ kind: 'failed', message: SAID });
    expect(undoneFailure(refusal(13))).toEqual({
      kind: 'failed',
      message: `Nothing was saved: ${SAID}`
    });
  });

  it('repeats none of a write whose outcome is not known', () => {
    for (const failure of [writeFailure(refusal(91)), commitFailure(refusal(91))]) {
      expect(failure).toEqual({
        kind: 'unknown',
        message: `${SAID} The write may or may not have been applied.`
      });
    }
  });
});
