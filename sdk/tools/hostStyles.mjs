// The Tailwind utilities the host's own style sheet defines, which an extension's sheet must not declare again.
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { __unstable__loadDesignSystem } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import * as layout from './layout.mjs';

/**
 * Tailwind's candidates in the files `src/styles/global.css` lists with `@source` (the host still scans `extensions/`, so
 * this holds every utility a built-in or packaged extension uses today). In the SDK, the list `sdk:export` saved.
 */
export function hostCandidates() {
  const sdkCandidates = layout.sdkHostCandidates();
  if (sdkCandidates) return sdkCandidates;
  const { stylesDir } = layout;
  const globalCss = readFileSync(join(stylesDir, 'global.css'), 'utf8');
  const sources = [...globalCss.matchAll(/^@source\s+'([^']+)';/gm)].map(([, glob]) => {
    const full = resolve(stylesDir, glob);
    const firstGlob = full.search(/[*{]/);
    const base = firstGlob === -1 ? dirname(full) : dirname(full.slice(0, firstGlob) + 'x');
    const pattern = firstGlob === -1 ? basename(full) : full.slice(base.length + 1);
    return { base, pattern, negated: false };
  });
  return new Set(new Scanner({ sources }).scan());
}

/** The Tailwind input an extension's utilities are built from: the host theme by reference, then the utilities. */
export function extensionTailwindInput() {
  const theme = readFileSync(join(layout.stylesDir, 'theme.css'), 'utf8').replace(
    /@theme\s*\{/,
    '@theme reference {'
  );
  return [
    '@layer theme, base, components, utilities;',
    '@import "tailwindcss/theme.css" layer(theme) reference;',
    theme,
    '@import "tailwindcss/utilities.css" layer(utilities);'
  ].join('\n');
}

/**
 * The host candidates that are utilities an extension could use. The scan also picks up every other word in the host's
 * source, which is all the build never needs and which must not leave the host in the SDK.
 */
export async function hostUtilityCandidates() {
  return utilitiesOf([...hostCandidates()].sort());
}

let designSystem;

/** The candidates that are Tailwind utilities against the host theme, in their order. */
export async function utilitiesOf(candidates) {
  designSystem ??= __unstable__loadDesignSystem(extensionTailwindInput(), {
    base: layout.stylesDir
  });
  const css = (await designSystem).candidatesToCss(candidates);
  return candidates.filter((_, index) => css[index] !== null);
}
