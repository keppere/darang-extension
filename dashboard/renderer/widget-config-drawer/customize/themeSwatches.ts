import { useMemo } from 'react';
import type { ColorSwatch } from '@host/renderer/ui';
import { useThemeMode } from '@host/renderer/uiState';
import { resolveCssColor } from '@host/renderer/themeColors';

// ── Theme swatches for ColorPicker ─────────────────────────────────────────
// The picker emits concrete colours because widget options end up on a canvas,
// which cannot parse var(). Resolving the tokens live rather than copying their
// values keeps the swatches correct in every theme — and stops them going stale
// the moment a token is retuned.
export const THEME_SWATCH_TOKENS: { token: string; label: string }[] = [
  { token: '--color-accent', label: 'Accent' },
  { token: '--color-success', label: 'Success' },
  { token: '--color-warning', label: 'Warning' },
  { token: '--color-error', label: 'Error' },
  { token: '--color-ai', label: 'AI / Purple' },
  { token: '--color-text-secondary', label: 'Text Secondary' },
  { token: '--color-bg-surface', label: 'Surface' },
  { token: '--color-bg-panel', label: 'Panel' },
  { token: '--color-bg-base', label: 'Base' }
];

export function useThemeSwatches(): ColorSwatch[] {
  const computedTheme = useThemeMode();
  return useMemo(() => {
    // Read off the live document, so the theme is what invalidates this
    void computedTheme;
    return THEME_SWATCH_TOKENS.map(({ token, label }) => ({
      value: resolveCssColor(`var(${token})`),
      label
    }));
  }, [computedTheme]);
}
