import type { MongoValue } from './mongoValue';

/**
 * An ObjectId for a document that is not saved yet: the seconds since 1970, then 8 random bytes. With its `_id` chosen
 * here, a document whose save got no answer cannot be added a second time.
 */
export function newObjectId(now = Date.now()): MongoValue {
  const random = crypto.getRandomValues(new Uint8Array(8));
  const seconds = Math.floor(now / 1_000).toString(16);
  const rest = [...random].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return { kind: 'objectId', hex: seconds.padStart(8, '0') + rest };
}
