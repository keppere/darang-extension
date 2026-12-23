// Where the extension tooling finds the extensions and the host contract.
//
// The same scripts run in two places:
// - the host checkout, as scripts/extensions/ in keppere/darang: extensions in extensions/, the contract in
//   shared/extension-api/, host module sources in src/ and electron/;
// - the SDK, as sdk/tools/ in darang-extension (copied there by `npm run sdk:export`, next to sdk.json): the repo root
//   holds the extensions, the contract is the SDK's shared source, and the host modules exist only as declarations, so
//   the names a host module exports come from sdk/hostExports.json.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const toolsDir = dirname(fileURLToPath(import.meta.url));
const sdkRoot = resolve(toolsDir, '..');

/** True when these scripts run from an exported SDK rather than the host checkout. */
export const IN_SDK = existsSync(join(sdkRoot, 'sdk.json'));

/** The checkout the tooling works in: keppere/darang, or darang-extension. */
export const repoRoot = IN_SDK ? resolve(sdkRoot, '..') : resolve(toolsDir, '../..');

/** The folder that holds one folder per extension. */
export const extensionsDir = IN_SDK ? repoRoot : join(repoRoot, 'extensions');

/** `shared/extension-api/` (`@host/shared/*`): the host module tables, the package manifest rules, the catalog. */
export const contractDir = IN_SDK
  ? join(sdkRoot, 'src/shared/extension-api')
  : join(repoRoot, 'shared/extension-api');

/**
 * The node_modules folder packages are installed in: the repo's own, or, for darang-extension checked out as the host's
 * extensions/ submodule (an npm workspace), the host's, where npm hoists them. An installed one holds npm's
 * `.package-lock.json`; a bare folder a test runner leaves behind does not count.
 */
export const nodeModulesDir =
  [repoRoot, dirname(repoRoot)]
    .map(dir => join(dir, 'node_modules'))
    .find(dir => existsSync(join(dir, '.package-lock.json'))) ?? join(repoRoot, 'node_modules');

/** The release keys the app trusts (`shared/releaseKeys.ts`): a release build signs only with one of them. */
export const releaseKeysFile = IN_SDK
  ? join(sdkRoot, 'src/shared/releaseKeys.ts')
  : join(repoRoot, 'shared/releaseKeys.ts');

/** The package archive format (reading and writing `.dxt`). */
export const tarArchiveFile = IN_SDK
  ? join(toolsDir, 'tarArchive.ts')
  : join(repoRoot, 'electron/extension-host/packages/tarArchive.ts');

/** The host style sheet's theme and folder, for building an extension's Tailwind utilities against host tokens. */
export const stylesDir = IN_SDK ? join(sdkRoot, 'styles') : join(repoRoot, 'src/styles');

/** The tsconfig whose path aliases the scripts resolve. */
export const tsconfigFile = join(repoRoot, 'tsconfig.json');

/**
 * Alias prefix → folder, for the host modules whose source the tooling can read. In the SDK only the shared ones have
 * source; the renderer, main and worker modules are declarations (their export names are in hostExports.json).
 */
export function hostAliasRoots() {
  if (IN_SDK) {
    return [
      ['@host/shared/', join(sdkRoot, 'src/shared/extension-api')],
      ['@shared/', join(sdkRoot, 'src/shared')],
      ['@core/', join(sdkRoot, 'src/core')]
    ];
  }
  return [
    ['@host/renderer/', join(repoRoot, 'src/extension-host')],
    ['@host/main/', join(repoRoot, 'electron/extension-host')],
    ['@host/worker/', join(repoRoot, 'electron/extension-host/worker')],
    ['@host/shared/', join(repoRoot, 'shared/extension-api')],
    ['@shared/', join(repoRoot, 'shared')],
    ['@renderer/', join(repoRoot, 'src')],
    ['@electron/', join(repoRoot, 'electron')],
    ['@core/', join(repoRoot, 'core')]
  ];
}

let hostExportsJson;

/** In the SDK: the names each declaration-only host module exports, per process (`undefined` in the host checkout). */
export function sdkHostExports(processName, id) {
  if (!IN_SDK) return undefined;
  hostExportsJson ??= JSON.parse(readFileSync(join(sdkRoot, 'hostExports.json'), 'utf8'));
  return hostExportsJson[processName]?.[id];
}

/** In the SDK: the Tailwind candidates the host's own sheet defines (`undefined` in the host checkout). */
export function sdkHostCandidates() {
  if (!IN_SDK) return undefined;
  return new Set(JSON.parse(readFileSync(join(sdkRoot, 'styles/hostCandidates.json'), 'utf8')));
}
