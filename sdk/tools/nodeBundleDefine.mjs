import { spawnSync } from 'node:child_process';

// What every main and worker bundle of a package gets (scripts/extensions/build.mjs).
//
// `ws` (bundled with the Kubernetes client into the kube-worker) loads its optional native helpers inside a try/catch. A
// bundler that stubs an unresolvable optional peer with an empty module makes `require('bufferutil')` "succeed", and `ws`
// then calls `bufferUtil.mask`, which does not exist: any client frame of 48 bytes or more crashed the worker. These flags
// make `ws` use its pure-JS code, which is what a package ships (nodeBundleDefine.test.ts).
//
// CommonJS code reads `__dirname` and `__filename` (ssh2's wasm loader, at load), which an ES module lacks. The banner
// gives them private names and `define` points every free reference there. A banner that declared `__dirname` itself
// broke any bundle holding an ES module with its own top-level `__dirname` (`open`, under @azure/identity, in the SQL
// Server worker): esbuild does not see banner text, so nothing was renamed and the module failed to parse.
export const NODE_BUNDLE_DEFINE = Object.freeze({
  'process.env.WS_NO_BUFFER_UTIL': '"1"',
  'process.env.WS_NO_UTF_8_VALIDATE': '"1"',
  __dirname: '__darangModuleDir',
  __filename: '__darangModuleFile'
});

/**
 * The banner of a package's main or worker bundle: a real `require` (esbuild's ESM shim throws without one), the module's
 * own file and folder for `__filename` / `__dirname`, and a `require` rooted at the package's native modules for
 * `platform`. `index.mjs` sits one folder below the package root, next to `native/`.
 */
export function nodeBundleBanner(platform) {
  return `import { createRequire as __darangCreateRequire } from 'node:module';
import { fileURLToPath as __darangFileURLToPath } from 'node:url';
import { dirname as __darangDirname } from 'node:path';
const require = __darangCreateRequire(import.meta.url);
const __darangModuleFile = __darangFileURLToPath(import.meta.url);
const __darangModuleDir = __darangDirname(__darangModuleFile);
const __darangNativeRequire = __darangCreateRequire(new URL('../native/${platform}/node_modules/', import.meta.url));`;
}

/**
 * Throws unless Node can parse the bundle at `file`. esbuild leaves text it was not given to parse (the banner) unchecked,
 * so a clash with it only shows when the worker loads, where it reads as a failed connection.
 */
export function assertBundleParses(file) {
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (check.status !== 0) {
    const reason = check.stderr.split('\n').find(line => /Error/.test(line)) ?? check.stderr.trim();
    throw new Error(`${file} does not parse: ${reason}`);
  }
}
