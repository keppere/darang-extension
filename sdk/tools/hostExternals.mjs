import { existsSync, readFileSync, statSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import esbuild from 'esbuild';
import ts from 'typescript';
import { importTs } from './importTs.mjs';
import * as layout from './layout.mjs';
import { isSharedExtensionSource } from './sharedSources.mjs';

const DEFAULT_REPO_ROOT = layout.repoRoot;
const DEFAULT_CONTRACT = await importTs(join(layout.contractDir, 'hostModules.ts'));

const IDENTIFIER_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const NODE_BUILTINS = new Set([...builtinModules, ...builtinModules.map(m => `node:${m}`)]);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

function resolveSourceFile(basePath) {
  const candidates = [
    basePath,
    ...(basePath.endsWith('.js')
      ? [`${basePath.slice(0, -3)}.ts`, `${basePath.slice(0, -3)}.tsx`]
      : []),
    ...(basePath.endsWith('.mjs') ? [`${basePath.slice(0, -4)}.mts`] : []),
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.mts`,
    `${basePath}.js`,
    `${basePath}.jsx`,
    `${basePath}.mjs`,
    `${basePath}.css`,
    join(basePath, 'index.ts'),
    join(basePath, 'index.tsx'),
    join(basePath, 'index.js')
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function hostAliasRoots(repoRoot) {
  return repoRoot === layout.repoRoot ? layout.hostAliasRoots() : hostCheckoutRoots(repoRoot);
}

function hostCheckoutRoots(repoRoot) {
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

/** The folder holding the extensions for a repo root (the root itself in darang-extension). */
function extensionsDirOf(repoRoot) {
  return repoRoot === layout.repoRoot ? layout.extensionsDir : join(repoRoot, 'extensions');
}

function resolveHostSource(specifier, repoRoot) {
  for (const [prefix, targetRoot] of hostAliasRoots(repoRoot)) {
    if (specifier.startsWith(prefix)) {
      const sub = specifier.slice(prefix.length);
      return resolveSourceFile(join(targetRoot, sub));
    }
  }
  return null;
}

function inferExtensionId(filePath, repoRoot) {
  if (!filePath) return null;
  const extRoot = `${extensionsDirOf(repoRoot).replaceAll('\\', '/')}/`;
  const normalized = filePath.replaceAll('\\', '/');
  if (!normalized.startsWith(extRoot)) return null;
  const rest = normalized.slice(extRoot.length);
  const id = rest.split('/')[0];
  if (!id) return null;
  return id;
}

/** The half (`shared`, `main`, `worker`, `renderer`) of the extension file `filePath`, or null outside one. */
function inferExtensionHalf(filePath, repoRoot) {
  if (!inferExtensionId(filePath, repoRoot)) return null;
  const extRoot = `${extensionsDirOf(repoRoot).replaceAll('\\', '/')}/`;
  return filePath.replaceAll('\\', '/').slice(extRoot.length).split('/')[1] ?? null;
}

function inferExtensionIdFromEntryPoints(entryPoints, repoRoot) {
  if (!entryPoints) return null;
  const list = Array.isArray(entryPoints) ? entryPoints : Object.values(entryPoints);
  for (const entry of list) {
    const file = typeof entry === 'string' ? entry : entry?.in;
    const id = inferExtensionId(file ? resolve(repoRoot, file) : '', repoRoot);
    if (id) return id;
  }
  return null;
}

function loaderForPath(filePath) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'ts';
  if (lower.endsWith('.jsx')) return 'jsx';
  return 'js';
}

function isHostInternalSpecifier(specifier) {
  return (
    specifier.startsWith('@host/') ||
    specifier.startsWith('@shared/') ||
    specifier.startsWith('@renderer/') ||
    specifier.startsWith('@electron/') ||
    specifier.startsWith('@core/') ||
    specifier.startsWith('@ext/') ||
    specifier.startsWith('src/') ||
    specifier.startsWith('electron/') ||
    specifier.startsWith('shared/') ||
    specifier.startsWith('core/') ||
    specifier.startsWith('extensions/')
  );
}

/**
 * Replace `import('<async-id>')` dynamic import expressions with `globalThis.__darangHost.load('<async-id>')`.
 * Returns `null` when the file has no matching dynamic imports so esbuild keeps its native loader.
 */
function rewriteAsyncDynamicImports(sourceText, filePath, asyncIds, hostGlobal) {
  if (asyncIds.size === 0 || !sourceText.includes('import')) return null;

  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const edits = [];

  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      (ts.isStringLiteral(node.arguments[0]) ||
        ts.isNoSubstitutionTemplateLiteral(node.arguments[0]))
    ) {
      const id = node.arguments[0].text;
      if (asyncIds.has(id)) {
        edits.push({
          start: node.getStart(sourceFile),
          end: node.getEnd(),
          replacement: `globalThis.${hostGlobal}.load(${JSON.stringify(id)})`
        });
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  if (edits.length === 0) return null;

  edits.sort((a, b) => b.start - a.start);
  let output = sourceText;
  for (const edit of edits) {
    output = `${output.slice(0, edit.start)}${edit.replacement}${output.slice(edit.end)}`;
  }
  return output;
}

/** The aliased specifiers of `export * from '<specifier>'` statements in `filePath` (relative ones esbuild follows itself). */
function starReExportSpecifiers(filePath) {
  const sourceFile = ts.createSourceFile(
    filePath,
    readFileSync(filePath, 'utf8'),
    ts.ScriptTarget.Latest
  );
  return sourceFile.statements
    .filter(
      statement =>
        ts.isExportDeclaration(statement) &&
        !statement.exportClause &&
        !statement.isTypeOnly &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        !statement.moduleSpecifier.text.startsWith('.')
    )
    .map(statement => statement.moduleSpecifier.text);
}

function isInNodeModules(filePath) {
  return /(?:^|[\\/])node_modules(?:[\\/]|$)/.test(filePath);
}

/**
 * Reading a host module's exports bundles only that file: every import it makes stays external. The entry point is never
 * external, and a bare-name test alone would catch it on Windows, where an absolute path starts with a drive letter.
 */
export function externalSubimport(args) {
  if (args.kind === 'entry-point') return null;
  const isExternal = /^[^./]/.test(args.path) || /\.css$/.test(args.path);
  return isExternal ? { path: args.path, external: true } : null;
}

const subimportExternalsPlugin = {
  name: 'darang-externalize-subimports',
  setup(subBuild) {
    subBuild.onResolve({ filter: /.*/ }, externalSubimport);
  }
};

/**
 * The names each `sync` host module in `processName`'s table exports, as the build stubs them (`hostExports.json` in the
 * SDK, where the renderer, main and worker modules have no source). Ids with no source here (npm packages) are left out.
 */
export async function hostModuleExports(processName, repoRoot = DEFAULT_REPO_ROOT) {
  return hostExternals({ process: processName, repoRoot }).exportsOfSyncModules();
}

/**
 * esbuild plugin that rewrites every host module import in an extension build to `globalThis.__darangHost.get(id)`
 * (`sync`) or `globalThis.__darangHost.load(id)` (`async`, dynamic `import()` only), and rejects unlisted host
 * internals and static imports of `async` libraries.
 */
export function hostExternalsPlugin(options) {
  return hostExternals(options).plugin;
}

function hostExternals({ process: processName, extensionId, repoRoot = DEFAULT_REPO_ROOT }) {
  const contract = DEFAULT_CONTRACT;
  const hostGlobal = contract.HOST_MODULE_GLOBAL;
  const entries = contract.HOST_MODULES_BY_PROCESS[processName];
  if (!entries) {
    throw new Error(
      `Unknown extension process "${processName}". Expected renderer, main, or worker.`
    );
  }

  const syncIds = new Set(entries.filter(e => e.kind === 'sync').map(e => e.id));
  const asyncIds = new Set(entries.filter(e => e.kind === 'async').map(e => e.id));
  const tsExportCache = new Map();
  const npmExportCache = new Map();
  const req = createRequire(join(repoRoot, 'package.json'));

  async function getTsExports(entryPath, platform) {
    const cacheKey = `${platform}:${entryPath}`;
    if (tsExportCache.has(cacheKey)) return tsExportCache.get(cacheKey);
    const result = await esbuild.build({
      entryPoints: [entryPath],
      bundle: true,
      write: false,
      format: 'esm',
      platform,
      jsx: 'automatic',
      metafile: true,
      logLevel: 'silent',
      plugins: [subimportExternalsPlugin]
    });
    const outputMeta = Object.values(result.metafile.outputs)[0];
    const exports = new Set(outputMeta?.exports ?? []);
    // The probe keeps every aliased import external, so esbuild cannot list what `export * from '@renderer/…'` brings in
    // (the `@host/*` front door, docs/ARCHITECTURE_PLAN.md B1): read those modules' names the same way.
    for (const specifier of starReExportSpecifiers(entryPath)) {
      const targetPath = resolveHostSource(specifier, repoRoot);
      if (!targetPath) continue;
      for (const name of await getTsExports(targetPath, platform)) {
        if (name !== 'default') exports.add(name);
      }
    }
    const names = [...exports];
    tsExportCache.set(cacheKey, names);
    return names;
  }

  async function getNpmExports(specifier) {
    if (npmExportCache.has(specifier)) return npmExportCache.get(specifier);
    let mod;
    try {
      mod = req(specifier);
    } catch {
      mod = await import(specifier);
    }
    const named = Object.keys(mod).filter(
      key => IDENTIFIER_RE.test(key) && key !== '__esModule' && key !== 'default'
    );
    npmExportCache.set(specifier, named);
    return named;
  }

  async function exportsOfSyncModules() {
    const platform = processName === 'renderer' ? 'browser' : 'node';
    const result = {};
    for (const id of [...syncIds].sort()) {
      const sourcePath = resolveHostSource(id, repoRoot);
      if (!sourcePath || sourcePath.endsWith('.css')) continue;
      result[id] = await getTsExports(sourcePath, platform);
    }
    return result;
  }

  const plugin = {
    name: 'darang-host-externals',
    setup(build) {
      const configuredExtId =
        extensionId ?? inferExtensionIdFromEntryPoints(build.initialOptions.entryPoints, repoRoot);
      const exportPlatform = processName === 'renderer' ? 'browser' : 'node';

      build.onLoad({ filter: /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, namespace: 'file' }, args => {
        if (isInNodeModules(args.path)) return null;
        const ext = args.path.slice(args.path.lastIndexOf('.')).toLowerCase();
        if (!SOURCE_EXTENSIONS.has(ext)) return null;
        const source = readFileSync(args.path, 'utf8');
        const rewritten = rewriteAsyncDynamicImports(source, args.path, asyncIds, hostGlobal);
        if (rewritten === null) return null;
        return { contents: rewritten, loader: loaderForPath(args.path) };
      });

      build.onResolve({ filter: /.*/ }, args => {
        const specifier = args.path;
        if (specifier.startsWith('.')) return null;

        const importerLabel = args.importer || '<entry>';

        if (asyncIds.has(specifier)) {
          return {
            errors: [
              {
                text: `Static import of async host module "${specifier}" is not allowed in "${importerLabel}"; use dynamic import().`
              }
            ]
          };
        }

        if (syncIds.has(specifier)) {
          const sourcePath = resolveHostSource(specifier, repoRoot);
          return {
            path: specifier,
            namespace: 'darang-host-sync',
            pluginData: { sourcePath }
          };
        }

        if (specifier.startsWith('@ext/')) {
          const ownId = configuredExtId ?? inferExtensionId(args.importer, repoRoot);
          if (ownId && (specifier === `@ext/${ownId}` || specifier.startsWith(`@ext/${ownId}/`))) {
            const sub =
              specifier === `@ext/${ownId}` ? '' : specifier.slice(`@ext/${ownId}/`.length);
            const target = resolveSourceFile(
              sub
                ? join(extensionsDirOf(repoRoot), ownId, sub)
                : join(extensionsDirOf(repoRoot), ownId)
            );
            if (!target) {
              return {
                errors: [
                  { text: `Cannot resolve extension module "${specifier}" in "${importerLabel}".` }
                ]
              };
            }
            return { path: target };
          }
          const importerHalf = inferExtensionHalf(args.importer, repoRoot) ?? processName;
          if (isSharedExtensionSource(specifier, importerHalf)) {
            const target = resolveSourceFile(
              join(extensionsDirOf(repoRoot), specifier.slice('@ext/'.length))
            );
            if (target) return { path: target };
          }
          return {
            errors: [
              {
                text: `Extension import "${specifier}" is not allowed from "${importerLabel}".`
              }
            ]
          };
        }

        if (isHostInternalSpecifier(specifier)) {
          return {
            errors: [
              {
                text: `Host module "${specifier}" is not in the ${processName} host module list (imported by "${importerLabel}").`
              }
            ]
          };
        }

        if (specifier === 'electron') {
          // An ES module's `import 'electron'` makes Electron replace `process.mainModule` with its own internal module
          // (every `require.main` lookup then fails), so the bundle loads it through `require` instead.
          if (processName === 'main' && args.namespace === 'darang-electron') {
            return { path: 'electron', external: true };
          }
          if (processName === 'main') return { path: 'electron', namespace: 'darang-electron' };
          return {
            errors: [
              {
                text: `"electron" cannot be imported in ${processName} extensions ("${importerLabel}").`
              }
            ]
          };
        }

        if (NODE_BUILTINS.has(specifier)) {
          if (processName === 'main' || processName === 'worker') {
            return { path: specifier, external: true };
          }
          if (!isInNodeModules(args.importer)) {
            return {
              errors: [
                {
                  text: `Node built-in "${specifier}" cannot be imported in renderer extensions ("${importerLabel}").`
                }
              ]
            };
          }
        }

        return null;
      });

      build.onLoad({ filter: /.*/, namespace: 'darang-electron' }, () => ({
        contents: "module.exports = require('electron');",
        loader: 'js'
      }));

      build.onLoad({ filter: /.*/, namespace: 'darang-host-sync' }, async args => {
        const specifier = args.path;
        const sourcePath = args.pluginData?.sourcePath;

        const sdkExports = sourcePath ? undefined : layout.sdkHostExports(processName, specifier);
        if (sourcePath || sdkExports) {
          if (sourcePath?.endsWith('.css')) {
            return {
              contents: `globalThis.${hostGlobal}.get(${JSON.stringify(specifier)});\n`,
              loader: 'js'
            };
          }
          const exports = sdkExports ?? (await getTsExports(sourcePath, exportPlatform));
          const named = exports.filter(name => name !== 'default' && IDENTIFIER_RE.test(name));
          const lines = [`const mod = globalThis.${hostGlobal}.get(${JSON.stringify(specifier)});`];
          if (exports.includes('default')) {
            lines.push('export default mod.default;');
          }
          if (named.length > 0) {
            lines.push(`export const { ${named.join(', ')} } = mod;`);
          }
          return { contents: lines.join('\n'), loader: 'js' };
        }

        const named = await getNpmExports(specifier);
        const lines = [
          `const mod = globalThis.${hostGlobal}.get(${JSON.stringify(specifier)});`,
          'const def = mod && (typeof mod === "object" || typeof mod === "function") && "default" in mod ? mod.default : mod;',
          'export default def;'
        ];
        if (named.length > 0) {
          lines.push(`export const { ${named.join(', ')} } = mod;`);
        }
        return { contents: lines.join('\n'), loader: 'js' };
      });
    }
  };
  return { plugin, exportsOfSyncModules };
}
