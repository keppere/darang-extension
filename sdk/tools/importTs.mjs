// Loads a TypeScript module from a build script. Node can't be relied on to strip types (some distro builds have no
// TypeScript support at all), so the module is bundled with esbuild, which also resolves the tsconfig path aliases.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { tsconfigFile } from './layout.mjs';

// Packages stay external, but the bundle runs from a temp folder where Node can't find them by name: point each one at
// its file in this repo's node_modules instead.
const TSCONFIG = JSON.parse(readFileSync(tsconfigFile, 'utf8'));
const ALIAS_PREFIXES = Object.keys(TSCONFIG.compilerOptions.paths).map(alias =>
  alias.replace(/\*$/, '')
);

/**
 * Where an import of the bundled module points. The entry point is never external: on Windows its absolute path starts
 * with a drive letter (`D:\\…`), which the bare-name filter alone would take for a package.
 */
export function resolveRepoPackage(args) {
  if (args.kind === 'entry-point') return undefined;
  if (args.path.startsWith('node:')) return { path: args.path, external: true };
  // Path aliases (`@shared/…`) are left to esbuild, which reads them from tsconfig.
  if (ALIAS_PREFIXES.some(prefix => args.path.startsWith(prefix))) return undefined;
  return { path: import.meta.resolve(args.path), external: true };
}

const resolveRepoPackages = {
  name: 'resolve-repo-packages',
  setup(builder) {
    builder.onResolve({ filter: /^[^./]/ }, resolveRepoPackage);
  }
};

/** The module at `file` (a path or `file:` URL), bundled for Node with its imports; packages stay external. */
export async function importTs(file) {
  const entry = file instanceof URL ? fileURLToPath(file) : file;
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent',
    plugins: [resolveRepoPackages]
  });
  const dir = mkdtempSync(join(tmpdir(), 'darang-ts-'));
  try {
    const out = join(dir, 'module.mjs');
    writeFileSync(out, result.outputFiles[0].contents);
    return await import(pathToFileURL(out).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
