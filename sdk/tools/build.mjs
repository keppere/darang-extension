// Builds extensions into signed `.dxt` packages (docs/RUNTIME_EXTENSIONS_PLAN.md §3.1, §3.8).
//   node scripts/extensions/build.mjs [<id> ...] [--out <dir>] [--release] [--platform <os>-<arch>]
// With no ids it builds the extensions the host can already load as packages. `--platform` builds a native package for
// another platform (macOS packages x64 and arm64 on one runner); only prebuilt bindings can be staged that way. Packages are signed with the release key
// from the environment, or with a test key kept under `<out>/test-key/` (see `packageWriter.mjs`).
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';
import { compile, optimize } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { build } from 'esbuild';
import { hostExternalsPlugin } from './hostExternals.mjs';
import { extensionTailwindInput, hostCandidates, utilitiesOf } from './hostStyles.mjs';
import { importTs } from './importTs.mjs';
import { NODE_BUNDLE_DEFINE, assertBundleParses, nodeBundleBanner } from './nodeBundleDefine.mjs';
import { stageNativeDependencies } from './nativeDeps.mjs';
import { BUILT_IN_EXTENSIONS } from './builtIn.mjs';
import * as layout from './layout.mjs';
import { loadSigningKey, writePackage } from './packageWriter.mjs';

const { readPackageArchive } = await importTs(layout.tarArchiveFile);

const { repoRoot, extensionsDir } = layout;
const { HOST_API_VERSION } = await importTs(join(layout.contractDir, 'packageManifest.ts'));

/**
 * By default, the extensions whose host footprint is down to 0 (`extension-registry/footprint.baseline.json`): the host no
 * longer names them, so they can load as packages (plan §6, P2). In darang-extension that is every extension folder.
 */
function defaultIds() {
  if (layout.IN_SDK) {
    return readdirSync(extensionsDir, { withFileTypes: true })
      .filter(
        entry => entry.isDirectory() && existsSync(join(extensionsDir, entry.name, 'manifest.ts'))
      )
      .map(entry => entry.name)
      .sort();
  }
  const baseline = JSON.parse(
    readFileSync(join(repoRoot, 'extension-registry/footprint.baseline.json'), 'utf8')
  );
  return Object.entries(baseline)
    .filter(([, count]) => count === 0)
    .map(([id]) => id);
}
const PROCESSES = ['main', 'worker', 'renderer'];
const HOST_PLATFORM = `${process.platform}-${process.arch}`;

function parseArgs(argv) {
  const ids = [];
  let out = join(repoRoot, 'out-ext');
  let release = false;
  let platform = HOST_PLATFORM;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') out = argv[++i];
    else if (argv[i] === '--release') release = true;
    else if (argv[i] === '--platform') platform = argv[++i];
    else ids.push(argv[i]);
  }
  if (!/^(darwin|linux|win32)-(x64|arm64)$/.test(platform ?? '')) {
    throw new Error(`--platform takes <os>-<arch> (e.g. darwin-x64), not "${platform}".`);
  }
  return { ids: ids.length > 0 ? ids : defaultIds(), out, release, platform };
}

const { ids, out, release, platform: PLATFORM } = parseArgs(process.argv.slice(2));

function entryOf(extDir, processName) {
  return ['index.ts', 'index.tsx'].map(name => join(extDir, processName, name)).find(existsSync);
}

/**
 * Native packages load with `require` from the package's own `native/<platform>/node_modules/`, never from the app
 * (plan K4). Each import of one becomes a CommonJS module that requires it there, so esbuild keeps named imports working.
 */
function nativeRequirePlugin(roots) {
  const filter = new RegExp(
    `^(${roots.map(root => root.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})$`
  );
  return {
    name: 'darang-native-require',
    setup(pluginBuild) {
      if (roots.length === 0) return;
      pluginBuild.onResolve({ filter }, args => ({ path: args.path, namespace: 'darang-native' }));
      pluginBuild.onLoad({ filter: /.*/, namespace: 'darang-native' }, args => ({
        contents: `module.exports = __darangNativeRequire(${JSON.stringify(args.path)});`,
        loader: 'js'
      }));
    }
  };
}

/**
 * Optional native add-ons ssh2 only tries (`cpu-features`, its `sshcrypto.node`): replaced by a module that throws, so
 * its own `try { require(…) }` falls back to JavaScript (slower ciphers, same protocol) and the package stays `any`
 * (plan decision 14, K-c).
 */
function optionalNativePlugin() {
  return {
    name: 'darang-optional-native',
    setup(pluginBuild) {
      // Only ssh2's: any other `.node` must fail the build (or be a declared native dependency).
      pluginBuild.onResolve({ filter: /^cpu-features$|\.node$/ }, args =>
        /[\\/]node_modules[\\/]ssh2[\\/]/.test(args.importer)
          ? { path: args.path, namespace: 'darang-optional-native' }
          : undefined
      );
      pluginBuild.onLoad({ filter: /.*/, namespace: 'darang-optional-native' }, args => ({
        contents: `throw new Error(${JSON.stringify(`${args.path} is not part of this package`)});`,
        loader: 'js'
      }));
    }
  };
}

async function bundleNode({ entry, outDir, outName = 'index', processName, nativeRoots }) {
  await build({
    entryPoints: { [outName]: entry },
    outdir: outDir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    banner: { js: nodeBundleBanner(PLATFORM) },
    define: NODE_BUNDLE_DEFINE,
    plugins: [
      nativeRequirePlugin(nativeRoots),
      optionalNativePlugin(),
      hostExternalsPlugin({ process: processName })
    ],
    logLevel: 'warning'
  });
  assertBundleParses(join(outDir, `${outName}.mjs`));
}

/**
 * Tailwind utilities the extension's own files use, built against the host theme so they resolve to its tokens. A
 * utility the host's sheet already defines is left out: declared again in a sheet loaded after the host's, it would
 * win over the host utilities that Tailwind orders after it (`flex-col` over `flex-row`), docs/RUNTIME_EXTENSIONS_PLAN.md
 * §9 P2 notes.
 */
async function tailwindCss(extDir, hostDefined) {
  const compiler = await compile(extensionTailwindInput(), {
    base: layout.stylesDir,
    onDependency() {}
  });
  const scanner = new Scanner({
    sources: [
      { base: extDir, pattern: '**/*.{ts,tsx}', negated: false },
      { base: extDir, pattern: '**/*.test.{ts,tsx}', negated: true }
    ]
  });
  // Only real utilities count: the scan also yields every other word in the source, and the SDK's list of what the host
  // defines holds utilities only.
  const own = (await utilitiesOf(scanner.scan())).filter(candidate => !hostDefined.has(candidate));
  return own.length > 0 ? optimize(compiler.build(own), { minify: true }).code : '';
}

async function bundleRenderer({ entry, outDir, extDir, hostDefined }) {
  await build({
    entryPoints: { index: entry },
    outdir: outDir,
    bundle: true,
    splitting: true,
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
    jsx: 'automatic',
    chunkNames: 'chunk-[hash]',
    assetNames: 'assets/[name]-[hash]',
    loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file', '.png': 'file', '.svg': 'file' },
    minify: true,
    plugins: [hostExternalsPlugin({ process: 'renderer' })],
    logLevel: 'warning'
  });
  // CSS the extension imports lands in `index.css`; the package serves one `style.css` with Tailwind's utilities first.
  const importedCssPath = join(outDir, 'index.css');
  const importedCss = existsSync(importedCssPath) ? readFileSync(importedCssPath, 'utf8') : '';
  rmSync(importedCssPath, { force: true });
  writeFileSync(
    join(outDir, 'style.css'),
    `${await tailwindCss(extDir, hostDefined)}\n${importedCss}`
  );
}

/**
 * Bundles each `name → source file` of a manifest map (utility-process `workers`, the DB worker's `dbTunnelOpeners`) into
 * `<folder>/<name>.mjs` against the worker host module table; returns the package's `name → path` map.
 */
async function bundleWorkerEntries(extDir, stageDir, entries, folder, nativeRoots) {
  if (!entries) return undefined;
  const paths = {};
  for (const [name, file] of Object.entries(entries)) {
    await bundleNode({
      entry: join(extDir, file),
      outDir: join(stageDir, folder),
      outName: name,
      processName: 'worker',
      nativeRoots
    });
    paths[name] = `${folder}/${name}.mjs`;
  }
  return paths;
}

/**
 * On macOS release builds, signs every native file with the Developer ID before the package is hashed and signed: the
 * app's Hardened Runtime refuses to load an unsigned library (plan §3.1). `DARANG_CODESIGN_IDENTITY` is set by
 * publish-extensions.yml after it imports the certificate.
 */
function codesignNativeFiles(stageDir) {
  const identity = process.env.DARANG_CODESIGN_IDENTITY;
  if (process.platform !== 'darwin' || !identity) return;
  const natives = readdirSync(join(stageDir, 'native'), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(node|dylib)$/.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name));
  for (const file of natives) {
    execFileSync(
      'codesign',
      ['--force', '--timestamp', '--options', 'runtime', '--sign', identity, file],
      {
        stdio: 'inherit'
      }
    );
  }
}

async function buildExtension(id, out, key, hostDefined) {
  const extDir = join(extensionsDir, id);
  const { manifest } = await importTs(join(extDir, 'manifest.ts'));
  if (manifest.id !== id) throw new Error(`${id}/manifest.ts names "${manifest.id}".`);

  const stageDir = join(out, 'stage', id);
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });
  // The icon the catalog shows before the extension is installed (generated by extension-registry/catalogEntries.test.tsx).
  const icon = join(extDir, 'icon.svg');
  if (existsSync(icon)) writeFileSync(join(stageDir, 'icon.svg'), readFileSync(icon));

  const nativeRoots = manifest.nativeDependencies ?? [];
  const processes = [];
  for (const processName of PROCESSES) {
    const entry = entryOf(extDir, processName);
    if (!entry) continue;
    processes.push(processName);
    const outDir = join(stageDir, processName);
    if (processName === 'renderer') await bundleRenderer({ entry, outDir, extDir, hostDefined });
    else await bundleNode({ entry, outDir, processName, nativeRoots });
  }
  if (processes.length === 0) throw new Error(`${id} has no main, worker or renderer entry.`);
  const workers = await bundleWorkerEntries(
    extDir,
    stageDir,
    manifest.workers,
    'workers',
    nativeRoots
  );
  const dbTunnelOpeners = await bundleWorkerEntries(
    extDir,
    stageDir,
    manifest.dbTunnelOpeners,
    'db-tunnels',
    nativeRoots
  );
  if (nativeRoots.length > 0) {
    stageNativeDependencies({
      roots: nativeRoots,
      nodeModules: join(repoRoot, 'node_modules'),
      platform: PLATFORM,
      stageDir
    });
    codesignNativeFiles(stageDir);
  }

  const [major, minor] = HOST_API_VERSION.split('.');
  const platform = nativeRoots.length > 0 ? PLATFORM : 'any';
  const fields = {
    id,
    label: manifest.label,
    ...(manifest.description ? { description: manifest.description } : {}),
    version: manifest.version,
    engines: { darang: `^${major}.${minor}` },
    platform,
    ...(manifest.kind ? { kind: manifest.kind } : {}),
    ...(manifest.activation ? { activation: manifest.activation } : {}),
    processes,
    ...(manifest.ipc ? { ipc: manifest.ipc } : {}),
    ...(manifest.dependsOn ? { dependsOn: manifest.dependsOn } : {}),
    ...(workers ? { workers } : {}),
    ...(dbTunnelOpeners ? { dbTunnelOpeners } : {}),
    ...(manifest.connectionKinds ? { connectionKinds: manifest.connectionKinds } : {}),
    ...(manifest.dialects ? { dialects: manifest.dialects } : {}),
    ...(manifest.documentKinds ? { documentKinds: manifest.documentKinds } : {}),
    ...(manifest.launcherItems ? { launcherItems: manifest.launcherItems } : {}),
    ...(manifest.settingsPages ? { settingsPages: manifest.settingsPages } : {}),
    ...(manifest.localTables ? { localTables: manifest.localTables } : {})
  };
  const outFile = join(out, `${id}-${manifest.version}-${platform}.dxt`);
  const written = writePackage({ stageDir, fields, key, outFile: `${outFile}.partial` });
  renameSync(`${outFile}.partial`, outFile);
  // An unpackaged app loads `bundled/`, so only packages for this machine go there. The installer ships only the built-in
  // packages (decision 2), per target platform: electron-builder.yml copies `builtin/<platform>-<arch>/`.
  if (PLATFORM === HOST_PLATFORM) bundle(outFile, join(out, 'bundled', id), manifest.version);
  if (BUILT_IN_EXTENSIONS.includes(id)) {
    bundle(outFile, join(out, 'builtin', PLATFORM, id), manifest.version);
  }
  return { outFile, files: Object.keys(written.files).length };
}

/**
 * Extracts a package as the app ships it, `<out>/bundled/<id>/<version>/` (copied to `resources/extensions` by
 * electron-builder only for the built-in ones, from `<out>/builtin/`; an unpackaged app reads `out-ext/bundled`). It is the package's own bytes, so the app verifies it
 * like an installed one (docs/RUNTIME_EXTENSIONS_PLAN.md §3.2).
 */
function bundle(packageFile, idDir, version) {
  rmSync(idDir, { recursive: true, force: true });
  const versionDir = join(idDir, version);
  for (const entry of readPackageArchive(readFileSync(packageFile))) {
    const full = join(versionDir, ...entry.path.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, entry.data);
  }
}

const key = loadSigningKey(join(out, 'test-key'), { release });
const hostDefined = hostCandidates();
for (const id of ids) {
  const { outFile, files } = await buildExtension(id, out, key, hostDefined);
  process.stdout.write(`${id}: ${files} files → ${outFile}${key.isTest ? ' (test key)' : ''}\n`);
}
