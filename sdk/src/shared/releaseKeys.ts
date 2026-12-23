// ──────────────────────────────────────────────
// The public halves of the keys that sign release packages. The app trusts exactly these (`electron/extension-host/packages/trustedKeys.ts`),
// and a release build refuses to sign with a key that isn't one of them (`scripts/extensions/packageWriter.mjs`), so a
// wrong signing secret fails the build instead of publishing packages no app accepts. `npm run sdk:export` ships this
// file, so darang-extension's tooling checks against the same list.
//
// The private halves are kept offline and in the publishing workflows' secrets. Each signing repo has a key of its own,
// so one can be retired without the other. A new key is added by `scripts/extensions/newReleaseKey.mjs` and must ship in
// a host release before anything signed with it is published; a key is retired only after that.
// ──────────────────────────────────────────────

/** A release signing key the app trusts. */
export interface ReleaseKey {
  /** The id a package's signature names (`DARANG_EXT_SIGNING_KEY_ID` when signing). */
  keyId: string;
  publisher: 'darang';
  /** The repository whose publishing workflows hold the private half. */
  signedIn: string;
  /** Ed25519 public key, PEM (SPKI). */
  publicKeyPem: string;
}

export const RELEASE_KEYS: readonly ReleaseKey[] = [
  {
    keyId: 'darang-ext-2026-12',
    publisher: 'darang',
    signedIn: 'keppere/darang',
    publicKeyPem:
      '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA/zMDPNmp/kzx5T0u31xJ/Cwzou8PWK7f+lpC2oStBgg=\n-----END PUBLIC KEY-----\n'
  },
  {
    keyId: 'darang-extension-2026-12',
    publisher: 'darang',
    signedIn: 'keppere/darang-extension',
    publicKeyPem:
      '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAn/BPn74wmi+CYY7m3rxAZsIWkSqyEYCO4aYV83NGVY0=\n-----END PUBLIC KEY-----\n'
  }
];
