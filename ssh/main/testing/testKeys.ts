// ──────────────────────────────────────────────
// SSH key pairs for tests.
//
// ssh2 1.17's `utils.generateKeyPairSync('ed25519')` writes a malformed OpenSSH
// private key about 1 time in 300: the blob comes out one byte short and its own
// `parseKey` (and so `new Server({ hostKeys })` / `connect({ privateKey })`)
// rejects it with "Malformed OpenSSH private key". Tests generate fresh keys on
// every run, so that surfaced as random CI failures. Generate until the key
// parses back.
//
// Kept free of path aliases so the Playwright e2e specs can import it too.
// ──────────────────────────────────────────────

import { utils } from 'ssh2';

type KeyPairOptions = Parameters<typeof utils.generateKeyPairSync>[1];

const MAX_ATTEMPTS = 20;

/** An ed25519 key pair that ssh2 is guaranteed to be able to parse. */
export function generateTestKeyPair(
  options?: KeyPairOptions
): ReturnType<typeof utils.generateKeyPairSync> {
  const passphrase = options && 'passphrase' in options ? options.passphrase : undefined;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const pair = options
      ? utils.generateKeyPairSync('ed25519', options)
      : utils.generateKeyPairSync('ed25519');
    if (!(utils.parseKey(pair.private, passphrase) instanceof Error)) return pair;
  }
  throw new Error(`ssh2 produced ${MAX_ATTEMPTS} unparseable ed25519 keys in a row`);
}
