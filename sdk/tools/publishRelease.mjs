// Publishes built extension packages, for darang-extension's .github/workflows/publish.yml.
//   node scripts/extensions/publishRelease.mjs plan <ext/<id>/v<version>>        → GitHub outputs: id, version, matrix
//   node scripts/extensions/publishRelease.mjs release <file.dxt> ... [--dry-run [--allow-test-key]]
//   node scripts/extensions/publishRelease.mjs store <id> [--dry-run]
//   node scripts/extensions/publishRelease.mjs media <id> [--dry-run]
//   node scripts/extensions/publishRelease.mjs revoke <id> <version> [--dry-run]
// `release` uploads each package as an asset of the `<id>-v<version>` release in keppere/darang-releases (with `gh`), then
// registers it in the darang-server catalog (`POST /extensions`, CI admin token) with its store page data
// (`extensions/<id>/store/store.json`). `store` sends only the store text and screenshots
// of an extension already in the catalog (`PUT /extensions/<id>/store`), so they change without a new version. Both first
// put the screenshots (`extensions/<id>/store/*.webp`) at `media/<id>/` on darang-releases' default branch, which the
// catalog's screenshot URLs point to; `media` does only that. `revoke` withdraws one released version
// (`POST /extensions/<id>/<version>/revoke`): the catalog stops offering it within a minute, and an app
// stops it after it next reads the catalog (about a day at the latest), some packages only at the next start.
// `--dry-run` prints what would be sent and sends nothing; with `--allow-test-key` it accepts test-key packages, so a dry run
// needs no release key. A version is published once: `release` refuses a file whose name is already on the release with
// other contents, and skips one with the same contents, so a re-run after a partial failure finishes the job.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { importTs } from './importTs.mjs';
import * as layout from './layout.mjs';
import { TEST_KEY_ID, TEST_PUBLISHER } from './packageWriter.mjs';

const REPO_ROOT = layout.repoRoot;

/** The folder holding the extensions for `repoRoot` (darang-extension's root is that folder itself). */
function extensionsDirOf(repoRoot) {
  return repoRoot === layout.repoRoot ? layout.extensionsDir : join(repoRoot, 'extensions');
}

export const RELEASES_REPO = 'keppere/darang-releases';
export const DEFAULT_SERVER_URL = 'https://api.darang.dev';

const TAG = /^ext\/([a-z][a-z0-9-]{0,63})\/v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;

/**
 * The runners that build a package with native code, one per platform it ships for. Intel macOS builds on
 * `macos-15-intel`: GitHub retired `macos-13`, and a job on a retired label waits for a runner that never comes.
 */
export const NATIVE_RUNNERS = [
  { os: 'ubuntu-latest', platform: 'linux-x64' },
  { os: 'macos-15-intel', platform: 'darwin-x64' },
  { os: 'macos-latest', platform: 'darwin-arm64' },
  { os: 'windows-latest', platform: 'win32-x64' }
];
/** The catalog's icon limit: `MAX_ICON_BYTES` in shared/extension-api/catalog.ts (a test keeps them equal). */
export const MAX_ICON_BYTES = 16 * 1024;

/** A package without native code is built once, as `any`. */
export const ANY_RUNNER = [{ os: 'ubuntu-latest', platform: 'any' }];

/** `ext/<id>/v<version>` → its id and version; throws on any other tag. */
export function parseExtensionTag(tag) {
  const match = TAG.exec(tag);
  if (!match) throw new Error(`"${tag}" is not an extension tag (ext/<id>/v<major.minor.patch>).`);
  return { id: match[1], version: match[2] };
}

/** What to build for a tag, from the extension's source manifest; the tag must name the manifest's version. */
export function releasePlan(tag, manifest) {
  const { id, version } = parseExtensionTag(tag);
  if (manifest.id !== id) throw new Error(`The tag names ${id}, the manifest ${manifest.id}.`);
  if (manifest.version !== version) {
    throw new Error(
      `The tag names ${id} ${version}, but extensions/${id}/manifest.ts is at ${manifest.version}.`
    );
  }
  const isNative = (manifest.nativeDependencies ?? []).length > 0;
  return { id, version, matrix: isNative ? NATIVE_RUNNERS : ANY_RUNNER };
}

export function releaseTag(id, version) {
  return `${id}-v${version}`;
}

export function assetUrl(id, version, fileName) {
  return `https://github.com/${RELEASES_REPO}/releases/download/${releaseTag(id, version)}/${encodeURIComponent(fileName)}`;
}

/**
 * The ids a package provides, so the catalog can name data whose extension a device never had (plan decision 17). A
 * dialect package's dialect id is its id without `dialect-`: every dialect pack registers under that id.
 */
export function providesOf(manifest) {
  return {
    dialects: manifest.kind === 'dialect' ? [manifest.id.replace(/^dialect-/, '')] : [],
    connectionKinds: (manifest.connectionKinds ?? []).map(kind => kind.id),
    documentKinds: [...(manifest.documentKinds ?? [])]
  };
}

/** The package's `icon.svg` for the catalog, when it has one; one over the catalog's limit is refused. */
export function iconOf(entries) {
  const entry = entries.find(candidate => candidate.path === 'icon.svg');
  if (!entry) return {};
  if (entry.data.length > MAX_ICON_BYTES) {
    throw new Error(`icon.svg is ${entry.data.length} bytes; the catalog takes ${MAX_ICON_BYTES}.`);
  }
  return { icon: entry.data.toString('utf8') };
}

/** What a package runs, from its signed manifest: the store page's "What it can access" (the app derives the same). */
export async function accessOf(manifest) {
  const { packageAccess } = await importTs(join(layout.contractDir, 'packageAccess.ts'));
  return packageAccess(manifest);
}

/** `extensions/<id>/store/store.json`, parsed; undefined when the extension has none. */
export function readStoreSource(id, repoRoot = REPO_ROOT) {
  const file = join(extensionsDirOf(repoRoot), id, 'store', 'store.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
}

const STORE_SOURCE_KEYS = ['tagline', 'about', 'features', 'tags', 'screenshots'];
const SCREENSHOT_SOURCE_KEYS = ['file', 'caption', 'width', 'height'];
let catalogStoreModule;

function unknownKeys(value, allowed) {
  return Object.keys(value).filter(key => !allowed.includes(key));
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A `store.json` as the catalog's `store` (screenshot files become their darang-releases URLs), plus `access` when given.
 * Anything the catalog would drop is refused here, so a mistake fails the publish instead of vanishing from the store.
 */
export async function storeOf(id, source, access) {
  catalogStoreModule ??= importTs(join(layout.contractDir, 'catalogStore.ts'));
  const { parseCatalogStore, screenshotUrl, isScreenshotFileName } = await catalogStoreModule;
  const where = `extensions/${id}/store/store.json`;
  if (!isPlainObject(source)) throw new Error(`${where} must be an object.`);
  const extra = unknownKeys(source, STORE_SOURCE_KEYS);
  if (extra.length > 0) throw new Error(`${where} has unknown fields: ${extra.join(', ')}.`);
  const screenshots = (source.screenshots ?? []).map(shot => {
    if (!isPlainObject(shot) || unknownKeys(shot, SCREENSHOT_SOURCE_KEYS).length > 0) {
      throw new Error(`${where}: a screenshot has only ${SCREENSHOT_SOURCE_KEYS.join(', ')}.`);
    }
    if (typeof shot.file !== 'string' || !isScreenshotFileName(shot.file)) {
      throw new Error(`${where}: "${shot.file}" is not a .webp file name.`);
    }
    return {
      url: screenshotUrl(id, shot.file),
      caption: shot.caption,
      width: shot.width,
      height: shot.height
    };
  });
  const store = {
    ...Object.fromEntries(
      STORE_SOURCE_KEYS.filter(key => key !== 'screenshots' && source[key] !== undefined).map(
        key => [key, source[key]]
      )
    ),
    screenshots,
    ...(access && { access })
  };
  const parsed = parseCatalogStore(store, id) ?? {};
  const refused = Object.keys(store).filter(
    key => JSON.stringify(parsed[key]) !== JSON.stringify(store[key])
  );
  if (refused.length > 0) {
    throw new Error(
      `${where}: ${refused.join(', ')} would be dropped by the catalog (STORE_LIMITS in shared/extension-api/catalogStore.ts).`
    );
  }
  return store;
}

/** The largest screenshot file published (the store test checks every one). */
export const MAX_SCREENSHOT_BYTES = 400 * 1024;

/** Width and height of a WebP image from its header; undefined when the bytes are not a WebP image. */
export function webpSize(bytes) {
  if (
    bytes.length < 30 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    return undefined;
  }
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  }
  if (chunk === 'VP8 ') {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    const bits = bytes.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  return undefined;
}

/** The screenshot files a store.json lists, checked against the files next to it; throws on the first mismatch. */
export function screenshotFiles(id, source, repoRoot = REPO_ROOT) {
  const dir = join(extensionsDirOf(repoRoot), id, 'store');
  return (source.screenshots ?? []).map(shot => {
    const path = join(dir, shot.file);
    if (!existsSync(path))
      throw new Error(`extensions/${id}/store/${shot.file} is listed but missing.`);
    const bytes = readFileSync(path);
    if (bytes.length > MAX_SCREENSHOT_BYTES) {
      throw new Error(
        `extensions/${id}/store/${shot.file} is ${bytes.length} bytes; the limit is ${MAX_SCREENSHOT_BYTES}.`
      );
    }
    const size = webpSize(bytes);
    if (!size || size.width !== shot.width || size.height !== shot.height) {
      throw new Error(
        `extensions/${id}/store/${shot.file} is not a ${shot.width}x${shot.height} WebP image.`
      );
    }
    return { file: shot.file, bytes };
  });
}

/** The blob id git (and the GitHub contents API) gives these bytes, so an unchanged file is not committed again. */
export function gitBlobSha(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

const MEDIA_UPLOAD_ATTEMPTS = 5;

/** Commits one screenshot; tried again when another publish committed to darang-releases at the same moment (409). */
async function commitScreenshot(path, body, { ghJson, pause }) {
  for (let attempt = 1; ; attempt++) {
    try {
      await ghJson(['api', '-X', 'PUT', path, '--input', '-'], body);
      return;
    } catch (err) {
      if (attempt === MEDIA_UPLOAD_ATTEMPTS || !/HTTP 409/.test(String(err?.stderr ?? err))) {
        throw err;
      }
      // Random, so that two publishes which collided do not collide again.
      await pause(attempt * 1000 + Math.random() * 1000);
    }
  }
}

/**
 * Puts an extension's screenshots at `media/<id>/` on the default branch of darang-releases, one commit per changed
 * file, through `gh api` (the token needs contents: write there). `ghJson(args, body)` sends `body` as JSON
 * on stdin and returns the parsed reply, or undefined for a 404; it and `pause` are injectable for tests.
 */
export async function uploadMedia(
  id,
  { dryRun, ghJson, write, readStore = readStoreSource, pause = delay }
) {
  const source = readStore(id);
  if (source === undefined) throw new Error(`extensions/${id}/store/store.json does not exist.`);
  for (const { file, bytes } of screenshotFiles(id, source)) {
    const path = `repos/${RELEASES_REPO}/contents/media/${id}/${file}`;
    const existing = await ghJson(['api', path]);
    if (existing?.sha === gitBlobSha(bytes)) {
      write(`media/${id}/${file}: unchanged`);
      continue;
    }
    if (dryRun) {
      write(`[dry run] gh api -X PUT ${path} (${bytes.length} bytes)`);
      continue;
    }
    const body = {
      message: `media(${id}): ${file}`,
      content: bytes.toString('base64'),
      ...(existing?.sha && { sha: existing.sha })
    };
    await commitScreenshot(path, body, { ghJson, pause });
    write(`media/${id}/${file}: uploaded`);
  }
}

function defaultGhJson(args, body) {
  try {
    return JSON.parse(
      execFileSync('gh', args, {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        stdio: 'pipe',
        ...(body && { input: JSON.stringify(body) })
      })
    );
  } catch (err) {
    if (/HTTP 404/.test(String(err?.stderr ?? err))) return undefined;
    throw err;
  }
}

/**
 * The catalog registration for one package file, read from its own signed manifest. Refuses a test-key package unless
 * `allowTestKey` (dry runs only).
 */
export async function packageRecord(file, { allowTestKey = false } = {}) {
  const { readPackageArchive } = await importTs(layout.tarArchiveFile);
  const bytes = readFileSync(file);
  const entries = readPackageArchive(bytes);
  const manifestEntry = entries.find(entry => entry.path === 'manifest.json');
  if (!manifestEntry) throw new Error(`${file} has no manifest.json.`);
  const manifest = JSON.parse(manifestEntry.data.toString('utf8'));
  if (!allowTestKey && (manifest.keyId === TEST_KEY_ID || manifest.publisher === TEST_PUBLISHER)) {
    throw new Error(
      `${file} is signed with the test key; only release-key packages are published.`
    );
  }
  const fileName = basename(file);
  return {
    file,
    fileName,
    manifest,
    body: {
      id: manifest.id,
      label: manifest.label,
      description: manifest.description ?? null,
      kind: manifest.kind === 'dialect' ? 'dialect' : 'feature',
      provides: providesOf(manifest),
      ...iconOf(entries),
      version: manifest.version,
      platform: manifest.platform,
      engines: manifest.engines.darang,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      url: assetUrl(manifest.id, manifest.version, fileName)
    }
  };
}

/**
 * The `gh` calls that put the packages of one version on its release: creates the release unless `releaseExists`, then
 * uploads the `pending` ones (all by default). Nothing is overwritten: `pendingUploads` has already refused a changed file.
 */
export function uploadCommands(records, { releaseExists = false, pending = records } = {}) {
  const { id, version } = records[0].body;
  const tag = releaseTag(id, version);
  const commands = [];
  if (!releaseExists) {
    commands.push({
      args: [
        'release',
        'create',
        tag,
        '--repo',
        RELEASES_REPO,
        '--title',
        `${records[0].body.label} ${version}`,
        '--notes',
        `${id} ${version}`,
        // The app's updater reads the newest app version from this repository's latest release.
        '--latest=false'
      ]
    });
  }
  if (pending.length > 0) {
    commands.push({
      args: [
        'release',
        'upload',
        tag,
        ...pending.map(record => record.file),
        '--repo',
        RELEASES_REPO
      ]
    });
  }
  return commands;
}

/**
 * Compares the packages with the assets already on their release. Returns whether the release exists and the records
 * still to upload; a file already there with the same SHA-256 is skipped, and one with other contents is refused, so a
 * released version is never replaced. `ghJson` returns undefined for a missing release.
 */
export async function pendingUploads(records, ghJson) {
  const { id, version } = records[0].body;
  const existing = await ghJson([
    'api',
    `repos/${RELEASES_REPO}/releases/tags/${releaseTag(id, version)}`
  ]);
  if (existing === undefined) return { releaseExists: false, pending: records, uploaded: [] };
  const assets = new Map((existing.assets ?? []).map(asset => [asset.name, asset]));
  const pending = [];
  const uploaded = [];
  for (const record of records) {
    const asset = assets.get(record.fileName);
    if (asset === undefined) pending.push(record);
    else if (asset.digest === `sha256:${record.body.sha256}`) uploaded.push(record);
    else if (!asset.digest) {
      throw new Error(
        `${record.fileName} is already on the release and GitHub reports no digest to compare.`
      );
    } else {
      throw new Error(
        `${record.fileName} is already released with other contents; bump the version in ${id}/manifest.ts.`
      );
    }
  }
  return { releaseExists: true, pending, uploaded };
}

function runGh(commands, exec) {
  for (const command of commands) exec('gh', command.args);
}

async function register(record, { serverUrl, adminToken, fetchImpl }) {
  const res = await fetchImpl(`${serverUrl}/extensions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
    body: JSON.stringify(record.body)
  });
  // A re-run after a partial failure finds the version already registered; the asset upload above is idempotent too.
  if (res.status === 409) return 'already registered';
  if (!res.ok)
    throw new Error(`Registering ${record.fileName} failed: ${res.status} ${await res.text()}`);
  return 'registered';
}

/**
 * Uploads and registers packages of one extension version, each with the extension's store page data. With `dryRun` it only writes what it would do. `exec` and
 * `fetchImpl` are injectable for tests.
 */
export async function release(
  files,
  {
    dryRun,
    allowTestKey = false,
    serverUrl,
    adminToken,
    exec,
    fetchImpl,
    write,
    readStore = readStoreSource,
    ghJson = defaultGhJson
  }
) {
  if (files.length === 0) throw new Error('No packages to publish.');
  if (allowTestKey && !dryRun) throw new Error('Test-key packages are accepted in a dry run only.');
  const records = [];
  for (const file of files) records.push(await packageRecord(file, { allowTestKey }));
  const { id, version } = records[0].body;
  if (records.some(record => record.body.id !== id || record.body.version !== version)) {
    throw new Error('All packages of one release must be the same extension and version.');
  }
  const source = readStore(id);
  if (source !== undefined) {
    const store = await storeOf(id, source, await accessOf(records[0].manifest));
    for (const record of records) record.body.store = store;
  }
  const { releaseExists, pending, uploaded } = await pendingUploads(records, ghJson);
  for (const record of uploaded) write(`${record.fileName}: already on the release`);
  const commands = uploadCommands(records, { releaseExists, pending });
  if (dryRun) {
    for (const command of commands) write(`[dry run] gh ${command.args.join(' ')}`);
    if (source !== undefined) await uploadMedia(id, { dryRun, ghJson, write, readStore });
    for (const record of records)
      write(`[dry run] POST ${serverUrl}/extensions ${JSON.stringify(record.body)}`);
    return records;
  }
  if (!adminToken) throw new Error('EXTENSIONS_ADMIN_TOKEN is not set.');
  runGh(commands, exec);
  if (source !== undefined) await uploadMedia(id, { dryRun, ghJson, write, readStore });
  for (const record of records)
    write(`${record.fileName}: ${await register(record, { serverUrl, adminToken, fetchImpl })}`);
  return records;
}

/**
 * Replaces the store text and screenshots of an extension already in the catalog, at its current version; the server
 * keeps the `access` the last package publish recorded. With `dryRun` it only writes what it would send.
 */
export async function publishStore(
  id,
  {
    dryRun,
    serverUrl,
    adminToken,
    fetchImpl,
    write,
    readStore = readStoreSource,
    ghJson = defaultGhJson
  }
) {
  const source = readStore(id);
  if (source === undefined) throw new Error(`extensions/${id}/store/store.json does not exist.`);
  const store = await storeOf(id, source);
  const url = `${serverUrl}/extensions/${id}/store`;
  if (!dryRun && !adminToken) throw new Error('EXTENSIONS_ADMIN_TOKEN is not set.');
  // The screenshots first, so the catalog never points at an image that is not there yet.
  await uploadMedia(id, { dryRun, ghJson, write, readStore });
  if (dryRun) {
    write(`[dry run] PUT ${url} ${JSON.stringify(store)}`);
    return store;
  }
  const res = await fetchImpl(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
    body: JSON.stringify(store)
  });
  if (res.status === 404) throw new Error(`${id} is not in the catalog: publish a version first.`);
  if (!res.ok)
    throw new Error(`Updating the store of ${id} failed: ${res.status} ${await res.text()}`);
  write(`${id}: store updated`);
  return store;
}

/**
 * Withdraws one released version from the catalog: apps stop offering and running it, and the catalog falls back to the
 * newest version not withdrawn. The release files stay, so a revoked version is fixed with a new one, never replaced.
 */
export async function revokeVersion(
  id,
  version,
  { dryRun, serverUrl, adminToken, fetchImpl, write }
) {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error(`"${id}" is not an extension id.`);
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version)) {
    throw new Error(`"${version}" is not a version.`);
  }
  const url = `${serverUrl}/extensions/${id}/${version}/revoke`;
  if (dryRun) {
    write(`[dry run] POST ${url}`);
    return;
  }
  if (!adminToken) throw new Error('EXTENSIONS_ADMIN_TOKEN is not set.');
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${adminToken}` }
  });
  if (!res.ok)
    throw new Error(`Revoking ${id} ${version} failed: ${res.status} ${await res.text()}`);
  write(`${id} ${version}: revoked`);
}

function serverOptions(rest) {
  return {
    dryRun: rest.includes('--dry-run'),
    serverUrl: process.env.DARANG_SERVER_URL || DEFAULT_SERVER_URL,
    adminToken: process.env.EXTENSIONS_ADMIN_TOKEN,
    fetchImpl: fetch,
    write: line => process.stdout.write(`${line}\n`)
  };
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === 'plan') {
    const { id } = parseExtensionTag(rest[0] ?? '');
    const { manifest } = await importTs(join(layout.extensionsDir, id, 'manifest.ts'));
    const plan = releasePlan(rest[0], manifest);
    process.stdout.write(
      `id=${plan.id}\nversion=${plan.version}\nmatrix=${JSON.stringify(plan.matrix)}\n`
    );
    return;
  }
  if (command === 'release') {
    await release(
      rest.filter(arg => arg !== '--dry-run' && arg !== '--allow-test-key'),
      {
        ...serverOptions(rest),
        allowTestKey: rest.includes('--allow-test-key'),
        exec: (bin, args) => execFileSync(bin, args, { stdio: 'inherit' })
      }
    );
    return;
  }
  if (command === 'revoke') {
    const [id = '', version = ''] = rest.filter(arg => arg !== '--dry-run');
    await revokeVersion(id, version, serverOptions(rest));
    return;
  }
  if (command === 'store' || command === 'media') {
    const id = rest.find(arg => arg !== '--dry-run') ?? '';
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error(`"${id}" is not an extension id.`);
    if (command === 'store') await publishStore(id, serverOptions(rest));
    else await uploadMedia(id, { ...serverOptions(rest), ghJson: defaultGhJson });
    return;
  }
  throw new Error(
    'Usage: publishRelease.mjs plan <tag> | release <file.dxt> ... [--dry-run [--allow-test-key]] | store|media <id> [--dry-run] | revoke <id> <version> [--dry-run]'
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch(err => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
