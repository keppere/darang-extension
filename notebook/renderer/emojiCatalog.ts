import type { Gemoji } from 'gemoji';

export const EMOJI_CATEGORIES = [
  'Smileys & Emotion',
  'People & Body',
  'Animals & Nature',
  'Food & Drink',
  'Travel & Places',
  'Activities',
  'Objects',
  'Symbols',
  'Flags'
] as const;

export type EmojiCategory = (typeof EMOJI_CATEGORIES)[number];

export type EmojiSkinToneId =
  'default' | 'light' | 'medium-light' | 'medium' | 'medium-dark' | 'dark';

export interface EmojiSkinToneOption {
  id: EmojiSkinToneId;
  label: string;
  modifier: string;
  preview: string;
}

export const EMOJI_SKIN_TONES: readonly EmojiSkinToneOption[] = [
  { id: 'default', label: 'Default', modifier: '', preview: '👋' },
  { id: 'light', label: 'Light', modifier: '\u{1F3FB}', preview: '👋🏻' },
  { id: 'medium-light', label: 'Medium-Light', modifier: '\u{1F3FC}', preview: '👋🏼' },
  { id: 'medium', label: 'Medium', modifier: '\u{1F3FD}', preview: '👋🏽' },
  { id: 'medium-dark', label: 'Medium-Dark', modifier: '\u{1F3FE}', preview: '👋🏾' },
  { id: 'dark', label: 'Dark', modifier: '\u{1F3FF}', preview: '👋🏿' }
];

export interface EmojiEntry {
  emoji: string;
  names: readonly string[];
  tags: readonly string[];
  description: string;
  category: EmojiCategory;
  supportsSkinTone: boolean;
}

export const RECENT_EMOJIS_STORAGE_KEY = 'darang.notebook.recentEmojis';
export const SKIN_TONE_STORAGE_KEY = 'darang.notebook.emojiSkinTone';
export const MAX_RECENT_EMOJIS = 24;
export const EMOJI_SUGGESTION_QUERY_RE = /^[a-zA-Z0-9_+-]{2,}$/;

const CATEGORY_SET = new Set<string>(EMOJI_CATEGORIES);
const SKIN_TONE_MODIFIER_MAP = new Map<EmojiSkinToneId, string>(
  EMOJI_SKIN_TONES.map(tone => [tone.id, tone.modifier])
);
const SKIN_TONE_STRIP_RE = /[\u{1F3FB}-\u{1F3FF}]/gu;
const EMOJI_MODIFIER_BASE_START_RE = /^\p{Emoji_Modifier_Base}/u;
const EMOJI_MODIFIER_BASE_REPLACE_RE = /^(\p{Emoji_Modifier_Base})\uFE0F?/u;
const MULTI_PERSON_EXCLUDED = new Set(['👪', '👯', '👯‍♂️', '👯‍♀️', '🤼', '🤼‍♂️', '🤼‍♀️', '💏', '💑']);
const ZWJ_MULTI_PERSON_RE = /\u200D.*[\u{1F466}-\u{1F469}\u{1F9D1}\u{1F48B}\u2764]/u;
const PEOPLE_HOLDING_HANDS = '🧑‍🤝‍🧑';

let catalogPromise: Promise<readonly EmojiEntry[]> | null = null;
let cachedCatalog: readonly EmojiEntry[] | null = null;

function isEmojiCategory(category: string): category is EmojiCategory {
  return CATEGORY_SET.has(category);
}

/** Whether a base emoji supports a single Fitzpatrick skin-tone modifier. */
export function supportsSkinTone(emoji: string): boolean {
  if (!emoji || MULTI_PERSON_EXCLUDED.has(emoji)) return false;
  if (emoji === PEOPLE_HOLDING_HANDS) return true;
  if (ZWJ_MULTI_PERSON_RE.test(emoji)) return false;
  return EMOJI_MODIFIER_BASE_START_RE.test(emoji);
}

/** Apply the selected Fitzpatrick skin tone to a tone-capable emoji. */
export function applySkinTone(emoji: string, tone: EmojiSkinToneId): string {
  const modifier = SKIN_TONE_MODIFIER_MAP.get(tone) ?? '';
  if (!modifier || !supportsSkinTone(emoji)) return emoji;
  if (emoji === PEOPLE_HOLDING_HANDS) {
    return `🧑${modifier}\u200D🤝\u200D🧑${modifier}`;
  }
  return emoji.replace(EMOJI_MODIFIER_BASE_REPLACE_RE, `$1${modifier}`);
}

/** Strip Fitzpatrick skin-tone modifiers so variants match their base emoji in recents. */
export function stripSkinToneModifiers(emoji: string): string {
  return emoji.replace(SKIN_TONE_STRIP_RE, '');
}

function mapGemojiEntries(raw: readonly Gemoji[]): readonly EmojiEntry[] {
  const entries: EmojiEntry[] = [];
  for (const item of raw) {
    if (!item.emoji || item.names.length === 0 || !isEmojiCategory(item.category)) continue;
    entries.push({
      emoji: item.emoji,
      names: item.names,
      tags: item.tags,
      description: item.description,
      category: item.category,
      supportsSkinTone: supportsSkinTone(item.emoji)
    });
  }
  return entries;
}

/** Synchronously return the cached catalog if already loaded, otherwise `null`. */
export function getCachedEmojiCatalog(): readonly EmojiEntry[] | null {
  return cachedCatalog;
}

/** Lazily load and cache the offline gemoji catalog in its own separate bundle chunk. */
export function loadEmojiCatalog(): Promise<readonly EmojiEntry[]> {
  if (cachedCatalog) return Promise.resolve(cachedCatalog);
  if (!catalogPromise) {
    catalogPromise = import('gemoji')
      .then(({ gemoji }) => {
        const mapped = mapGemojiEntries(gemoji);
        cachedCatalog = mapped;
        return mapped;
      })
      .catch(err => {
        catalogPromise = null;
        throw err;
      });
  }
  return catalogPromise;
}

/** Reset the in-memory catalog cache (for unit tests only). */
export function resetEmojiCatalogCacheForTests(): void {
  catalogPromise = null;
  cachedCatalog = null;
}

function isValidSkinToneId(value: unknown): value is EmojiSkinToneId {
  return typeof value === 'string' && SKIN_TONE_MODIFIER_MAP.has(value as EmojiSkinToneId);
}

/** Read the persisted skin-tone preference from localStorage. */
export function getStoredSkinTone(): EmojiSkinToneId {
  if (typeof localStorage === 'undefined') return 'default';
  try {
    const raw = localStorage.getItem(SKIN_TONE_STORAGE_KEY);
    return isValidSkinToneId(raw) ? raw : 'default';
  } catch {
    return 'default';
  }
}

/** Persist the selected skin-tone preference to localStorage. */
export function setStoredSkinTone(tone: EmojiSkinToneId): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SKIN_TONE_STORAGE_KEY, tone);
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

/** Read the MRU recent emoji list from localStorage. */
export function getStoredRecentEmojis(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(RECENT_EMOJIS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const deduped: string[] = [];
    for (const item of parsed) {
      if (typeof item === 'string' && item.trim().length > 0 && !deduped.includes(item)) {
        deduped.push(item);
        if (deduped.length >= MAX_RECENT_EMOJIS) break;
      }
    }
    return deduped;
  } catch {
    return [];
  }
}

/** Prepend an inserted emoji to the MRU list in localStorage and return the updated list. */
export function recordRecentEmoji(emoji: string): string[] {
  const trimmed = emoji.trim();
  if (!trimmed) return getStoredRecentEmojis();
  const next = [trimmed, ...getStoredRecentEmojis().filter(item => item !== trimmed)].slice(
    0,
    MAX_RECENT_EMOJIS
  );
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(RECENT_EMOJIS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota or private-mode failures.
    }
  }
  return next;
}

function buildRecentBoostMap(recentEmojis: readonly string[]): Map<string, number> {
  const boost = new Map<string, number>();
  recentEmojis.forEach((emoji, idx) => {
    const bonus = 40 + (recentEmojis.length - idx);
    if (!boost.has(emoji)) boost.set(emoji, bonus);
    const stripped = stripSkinToneModifiers(emoji);
    if (!boost.has(stripped)) boost.set(stripped, bonus);
  });
  return boost;
}

function scoreEmojiMatch(
  entry: EmojiEntry,
  normalizedQuery: string,
  recentBoost: Map<string, number>
): { score: number; bestNameLen: number } {
  let score = 0;
  let bestNameLen = Number.POSITIVE_INFINITY;
  for (const name of entry.names) {
    const lower = name.toLowerCase();
    if (lower === normalizedQuery) {
      score = Math.max(score, 400);
      bestNameLen = Math.min(bestNameLen, lower.length);
    } else if (lower.startsWith(normalizedQuery)) {
      score = Math.max(score, 300);
      bestNameLen = Math.min(bestNameLen, lower.length);
    } else if (lower.includes(normalizedQuery)) {
      score = Math.max(score, 120);
      bestNameLen = Math.min(bestNameLen, lower.length);
    }
  }

  for (const tag of entry.tags) {
    const lower = tag.toLowerCase();
    if (lower === normalizedQuery) {
      score = Math.max(score, 240);
    } else if (lower.startsWith(normalizedQuery)) {
      score = Math.max(score, 180);
    } else if (lower.includes(normalizedQuery)) {
      score = Math.max(score, 90);
    }
  }

  const descLower = entry.description.toLowerCase();
  if (descLower === normalizedQuery) {
    score = Math.max(score, 260);
  } else if (descLower.split(/[\s-]+/).some(word => word.startsWith(normalizedQuery))) {
    score = Math.max(score, 150);
  } else if (descLower.includes(normalizedQuery)) {
    score = Math.max(score, 70);
  }

  if (score === 0) return { score: 0, bestNameLen };
  return { score: score + (recentBoost.get(entry.emoji) ?? 0), bestNameLen };
}

/** Search and rank emoji entries by shortcode names, tags, description, and recent usage. */
export function searchEmojis(
  catalog: readonly EmojiEntry[],
  query: string,
  options: { recentEmojis?: readonly string[]; limit?: number } = {}
): EmojiEntry[] {
  const limit = options.limit ?? 50;
  const normalized = query.trim().toLowerCase().replace(/^:/, '').replace(/:$/, '');
  if (!normalized) return catalog.slice(0, limit);

  const recentBoost = buildRecentBoostMap(options.recentEmojis ?? []);
  const scored: Array<{ entry: EmojiEntry; score: number; bestNameLen: number; index: number }> =
    [];

  for (let i = 0; i < catalog.length; i += 1) {
    const entry = catalog[i];
    const { score, bestNameLen } = scoreEmojiMatch(entry, normalized, recentBoost);
    if (score > 0) {
      scored.push({ entry, score, bestNameLen, index: i });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.bestNameLen - b.bestNameLen || a.index - b.index);
  return scored.slice(0, limit).map(item => item.entry);
}

export interface RectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SizeDimensions {
  width: number;
  height: number;
}

/** Compute fixed viewport coordinates near the caret while keeping the popover inside the window. */
export function computeEmojiPopoverPosition(
  anchor: RectBounds,
  popupSize: SizeDimensions,
  viewport: SizeDimensions,
  margin = 8
): { left: number; top: number; placement: 'bottom' | 'top' } {
  const gap = 6;
  const maxLeft = Math.max(margin, viewport.width - popupSize.width - margin);
  const left = Math.min(Math.max(margin, anchor.left), maxLeft);

  const maxTop = Math.max(margin, viewport.height - popupSize.height - margin);
  const spaceBelow = viewport.height - margin - (anchor.bottom + gap);
  const spaceAbove = anchor.top - gap - margin;

  if (spaceBelow >= popupSize.height || spaceBelow >= spaceAbove) {
    const top = Math.min(Math.max(margin, anchor.bottom + gap), maxTop);
    return { left, top, placement: 'bottom' };
  }

  const top = Math.min(Math.max(margin, anchor.top - popupSize.height - gap), maxTop);
  return { left, top, placement: 'top' };
}
