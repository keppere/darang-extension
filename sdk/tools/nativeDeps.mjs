// Copies an extension's native packages into `native/<platform>/node_modules/` of its staged package, keeping the npm
// layout they load themselves from (plan K4: a native package finds its helper files and platform bindings relative to itself).
import { cpSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

/** Files a package never needs at run time (plan §9, P0 change 2). Licences stay. */
const PRUNED = /(\.d\.ts|\.d\.mts|\.d\.cts|\.map|\.md|\.markdown)$/i;
/** Native build inputs (C/C++ sources and headers, gyp and make files): only `npm rebuild` reads them, never Node. */
const BUILD_INPUT = /(\.(c|cc|cpp|h|hpp|gyp|gypi|mk)|[\\/]Makefile)$/;
const LICENCE_FILE = /^(licen[cs]e|copying|notice)/i;
const NATIVE_FILE = /\.(node|dylib|dll|so(\.\d+)*)$/;

/** A `prebuilds/<platform>-<arch>/` folder (the `prebuildify` layout) built for another platform. */
function otherPlatformPrebuild(relPath, platform) {
  const match = /(?:^|[\\/])prebuilds[\\/]([^\\/]+)/.exec(relPath);
  return match !== null && !match[1].startsWith(platform);
}

function resolvePackage(name, searchDirs, topLevelDir) {
  for (const dir of searchDirs) {
    const pkgDir = join(dir, name);
    const pkgJsonPath = join(pkgDir, 'package.json');
    if (existsSync(pkgJsonPath)) {
      return {
        pkgDir,
        isTopLevel: dir === topLevelDir,
        pkg: JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
      };
    }
  }
  return undefined;
}

/** Whether a package's `os`, `cpu` and `libc` fields allow `platform` (`linux-x64`); glibc is the Linux target. */
function fitsPlatform(pkg, platform) {
  const [os, cpu] = platform.split('-');
  const allows = (list, value) =>
    !list ||
    list.includes(value) ||
    (!list.some(v => !v.startsWith('!')) && !list.includes(`!${value}`));
  return allows(pkg.os, os) && allows(pkg.cpu, cpu) && (!pkg.libc || pkg.libc.includes('glibc'));
}

/**
 * The names of `roots` and every package they depend on at run time (`dependencies`, plus the
 * `optionalDependencies` installed here that fit `platform`), found in `nodeModules` (walking nested `node_modules`
 * up to the top level, the way Node resolves). A missing required package fails.
 */
export function nativeClosure(roots, nodeModules, platform) {
  const names = new Set();
  const visited = new Set();
  const visit = (name, required, searchDirs) => {
    const found = resolvePackage(name, searchDirs, nodeModules);
    if (!found) {
      if (required) {
        throw new Error(`Native dependency "${name}" is not installed in ${nodeModules}.`);
      }
      return;
    }
    if (visited.has(found.pkgDir)) return;
    if (!fitsPlatform(found.pkg, platform)) {
      if (required) throw new Error(`Native dependency "${name}" does not support ${platform}.`);
      return;
    }
    visited.add(found.pkgDir);
    if (found.isTopLevel) names.add(name);
    const childSearchDirs = [join(found.pkgDir, 'node_modules'), ...searchDirs];
    for (const dep of Object.keys(found.pkg.dependencies ?? {})) {
      visit(dep, true, childSearchDirs);
    }
    for (const dep of Object.keys(found.pkg.optionalDependencies ?? {})) {
      visit(dep, false, childSearchDirs);
    }
  };
  for (const root of roots) visit(root, true, [nodeModules]);
  return [...names].sort();
}

function hasNativeFile(dir) {
  if (!existsSync(dir)) return false;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (hasNativeFile(full)) return true;
    } else if (NATIVE_FILE.test(entry.name)) {
      return true;
    }
  }
  return false;
}

/** Copies the closure of `roots` into `<stageDir>/native/<platform>/node_modules/`, pruned. Returns the package names. */
export function stageNativeDependencies({ roots, nodeModules, platform, stageDir }) {
  const names = nativeClosure(roots, nodeModules, platform);
  const stagedNodeModules = join(stageDir, 'native', platform, 'node_modules');
  for (const name of names) {
    const pkgRoot = join(nodeModules, name);
    cpSync(pkgRoot, join(stagedNodeModules, name), {
      recursive: true,
      filter: source => {
        const rel = relative(pkgRoot, source);
        if (otherPlatformPrebuild(rel, platform)) return false;
        if (LICENCE_FILE.test(basename(source))) return true;
        return !PRUNED.test(source) && !BUILD_INPUT.test(source);
      }
    });
  }
  if (roots.length > 0 && !hasNativeFile(stagedNodeModules)) {
    throw new Error(
      `Native dependencies (${roots.join(', ')}) staged no native binary for ${platform}.`
    );
  }
  return names;
}
