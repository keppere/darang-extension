// Turns a staged extension folder into a signed `.dxt` package (docs/RUNTIME_EXTENSIONS_PLAN.md §3.1, K2).
// Used by `scripts/extensions/build.mjs`; the verifier on the other side is `electron/extension-host/packages/packageVerifier.ts`.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign
} from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { importTs } from './importTs.mjs';
import { contractDir, releaseKeysFile, tarArchiveFile } from './layout.mjs';

const { writePackageArchive } = await importTs(tarArchiveFile);
const { packageManifestProblems } = await importTs(join(contractDir, 'packageManifest.ts'));
const { RELEASE_KEYS } = await importTs(releaseKeysFile);

/** A native library: hashed at install and checked by size and time when it loads (plan §9, P0 change 1). */
const NATIVE_FILE = /\.(node|dylib|dll|so(\.\d+)*)$/;

export const TEST_KEY_ID = 'darang-test';
export const TEST_PUBLISHER = 'darang-test';
export const PUBLISHER = 'darang';

/** Every file under `stageDir` as a sorted package-relative path. A symlink anywhere fails the build. */
export function listStagedFiles(stageDir) {
  const paths = [];
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error(`Symlinks can't go into a package: ${full}`);
      if (stat.isDirectory()) walk(full);
      else paths.push(relative(stageDir, full).split(sep).join('/'));
    }
  };
  walk(stageDir);
  return paths.sort();
}

function assertEd25519PrivateKey(privateKey) {
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error(
      `Signing key must be Ed25519, got "${privateKey.asymmetricKeyType ?? 'unknown'}".`
    );
  }
}

/**
 * The key packages are signed with. A release build (`--release` or `CI=true`) requires `DARANG_EXT_SIGNING_KEY_FILE`
 * (Ed25519 private key, PEM) and `DARANG_EXT_SIGNING_KEY_ID` (never `darang-test`), and the pair must be one of the
 * app's release keys (`releaseKeys`, `shared/releaseKeys.ts`). Otherwise a test key is made once under
 * `<keyDir>` and reused, signing as publisher `darang-test`.
 */
export function loadSigningKey(keyDir, { release = false, releaseKeys = RELEASE_KEYS } = {}) {
  const keyFile = process.env.DARANG_EXT_SIGNING_KEY_FILE;
  if (keyFile) {
    const keyId = process.env.DARANG_EXT_SIGNING_KEY_ID;
    if (!keyId)
      throw new Error('DARANG_EXT_SIGNING_KEY_FILE is set without DARANG_EXT_SIGNING_KEY_ID.');
    if (keyId === TEST_KEY_ID) {
      throw new Error(`DARANG_EXT_SIGNING_KEY_ID cannot be "${TEST_KEY_ID}" for a release key.`);
    }
    const privateKey = createPrivateKey(readFileSync(keyFile));
    assertEd25519PrivateKey(privateKey);
    assertTrustedReleaseKey(keyId, privateKey, releaseKeys);
    return {
      keyId,
      publisher: PUBLISHER,
      privateKey,
      publicKeyPem: publicPem(privateKey),
      isTest: false
    };
  }
  // A CI build may sign with the test key only when it is the test-key build (`DARANG_TEST_KEYS=1`, plan §3.8).
  if (release || (process.env.CI === 'true' && process.env.DARANG_TEST_KEYS !== '1')) {
    throw new Error(
      'Release and CI builds require DARANG_EXT_SIGNING_KEY_FILE and DARANG_EXT_SIGNING_KEY_ID.'
    );
  }
  const privatePath = join(keyDir, 'private.pem');
  if (!existsSync(privatePath)) {
    mkdirSync(keyDir, { recursive: true, mode: 0o700 });
    const { privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(privatePath, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600
    });
  }
  const privateKey = createPrivateKey(readFileSync(privatePath));
  assertEd25519PrivateKey(privateKey);
  const publicKeyPem = publicPem(privateKey);
  writeFileSync(join(keyDir, 'public.pem'), publicKeyPem);
  return {
    keyId: TEST_KEY_ID,
    publisher: TEST_PUBLISHER,
    privateKey,
    publicKeyPem,
    isTest: true
  };
}

/**
 * A release key must be one the app trusts, under the same id: a package signed with any other key is refused at install,
 * so signing with it would only publish broken releases.
 */
function assertTrustedReleaseKey(keyId, privateKey, releaseKeys) {
  const trusted = releaseKeys.find(key => key.keyId === keyId);
  if (!trusted) {
    throw new Error(
      `DARANG_EXT_SIGNING_KEY_ID "${keyId}" is not a release key the app trusts (shared/releaseKeys.ts).`
    );
  }
  if (!createPublicKey(trusted.publicKeyPem).equals(createPublicKey(privateKey))) {
    throw new Error(
      `The signing key is not the "${keyId}" release key: its public half differs from shared/releaseKeys.ts.`
    );
  }
}

function publicPem(privateKey) {
  return createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
}

/**
 * Writes `outFile`: `manifest.json` (the given fields, the key's publisher and id, and every staged file with its
 * hash and size), `manifest.sig` over those exact bytes, then the files. Returns the manifest.
 */
export function writePackage({ stageDir, fields, key, outFile }) {
  const stagedPaths = listStagedFiles(stageDir);
  for (const path of stagedPaths) {
    if (path === 'manifest.json' || path === 'manifest.sig') {
      throw new Error(`Staged folder must not contain "${path}" at the package root.`);
    }
  }
  const files = stagedPaths.map(path => ({
    path,
    data: readFileSync(join(stageDir, path))
  }));
  const entries = Object.fromEntries(
    files.map(({ path, data }) => [
      path,
      {
        sha256: createHash('sha256').update(data).digest('hex'),
        size: data.length,
        ...(NATIVE_FILE.test(path) ? { native: true } : {})
      }
    ])
  );
  const manifest = {
    formatVersion: 1,
    ...fields,
    publisher: key.publisher,
    keyId: key.keyId,
    files: entries
  };
  const problems = packageManifestProblems(manifest);
  if (problems.length > 0) {
    throw new Error(`Invalid extension manifest: ${problems.join('; ')}.`);
  }
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  const signature = sign(null, manifestBytes, key.privateKey);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(
    outFile,
    writePackageArchive([
      { path: 'manifest.json', data: manifestBytes },
      { path: 'manifest.sig', data: signature },
      ...files
    ])
  );
  return manifest;
}
