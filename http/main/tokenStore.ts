import { createHash } from 'node:crypto';
import { connectionSecrets, requireUserId } from '@host/main/sealedConnections';
import { isRecord } from '@shared/utils/guards';
import type { OAuthToken } from '../shared/oauth';

const SECRET_NAME = 'oauth-tokens';
/** A sign-in whose address or client is edited leaves the token of the old one behind. */
const MAX_TOKENS = 20;

export interface TokenStore {
  /** `identity` names the sign-in: a token goes only to requests that sign in the same way. */
  read(environmentId: string, identity: string): Promise<OAuthToken | undefined>;
  save(environmentId: string, identity: string, token: OAuthToken): Promise<void>;
  remove(environmentId: string, identity: string): Promise<void>;
}

/** By sign-in, the oldest first. */
type StoredTokens = [key: string, token: OAuthToken][];

const optionalText = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

function readTokens(sealed: string | undefined): StoredTokens {
  const stored: unknown = sealed === undefined ? [] : JSON.parse(sealed);
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry: unknown): StoredTokens => {
    const [key, token] = Array.isArray(entry) ? (entry as unknown[]) : [];
    const accessToken = isRecord(token) ? optionalText(token.accessToken) : undefined;
    if (typeof key !== 'string' || !isRecord(token) || !accessToken) return [];
    const expiresAt = typeof token.expiresAt === 'number' ? token.expiresAt : undefined;
    return [[key, { accessToken, expiresAt, refreshToken: optionalText(token.refreshToken) }]];
  });
}

const keyOf = (identity: string): string => createHash('sha256').update(identity).digest('hex');

/** Tokens in the host's `connection_secrets`: sealed, on this device only, and gone with their environment. */
export function createTokenStore(): TokenStore {
  let lastWrite: Promise<unknown> = Promise.resolve();

  /** One at a time: each reads what is stored and writes it back changed. */
  function change(
    environmentId: string,
    edit: (tokens: StoredTokens) => StoredTokens
  ): Promise<void> {
    const write = lastWrite.then(async () => {
      const userId = await requireUserId();
      const tokens = readTokens(await connectionSecrets.read(userId, environmentId, SECRET_NAME));
      const changed = edit(tokens);
      // Nothing is read either while the master key is locked, and what is stored then must stay.
      if (tokens.length === 0 && changed.length === 0) return;
      if (changed.length === 0) {
        connectionSecrets.remove(userId, environmentId, SECRET_NAME);
        return;
      }
      const text = JSON.stringify(changed.slice(-MAX_TOKENS));
      if (!(await connectionSecrets.write(userId, environmentId, SECRET_NAME, text))) {
        throw new Error('The sign-in could not be saved: unlock your master secret key first.');
      }
    });
    lastWrite = write.catch(() => undefined);
    return write;
  }

  return {
    async read(environmentId, identity) {
      const userId = await requireUserId();
      const sealed = await connectionSecrets.read(userId, environmentId, SECRET_NAME);
      return new Map(readTokens(sealed)).get(keyOf(identity));
    },
    save: (environmentId, identity, token) =>
      change(environmentId, tokens => [
        ...tokens.filter(([key]) => key !== keyOf(identity)),
        [keyOf(identity), token]
      ]),
    remove: (environmentId, identity) =>
      change(environmentId, tokens => tokens.filter(([key]) => key !== keyOf(identity)))
  };
}
