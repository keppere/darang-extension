// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_RECENT_EMOJIS,
  RECENT_EMOJIS_STORAGE_KEY,
  SKIN_TONE_STORAGE_KEY,
  applySkinTone,
  computeEmojiPopoverPosition,
  getCachedEmojiCatalog,
  getStoredRecentEmojis,
  getStoredSkinTone,
  loadEmojiCatalog,
  recordRecentEmoji,
  resetEmojiCatalogCacheForTests,
  searchEmojis,
  setStoredSkinTone,
  stripSkinToneModifiers,
  supportsSkinTone
} from '@ext/notebook/renderer/emojiCatalog';

beforeEach(() => {
  localStorage.clear();
  resetEmojiCatalogCacheForTests();
  vi.restoreAllMocks();
});

describe('emojiCatalog — lazy loading and search', () => {
  it('lazily loads and caches the offline gemoji catalog', async () => {
    expect(getCachedEmojiCatalog()).toBeNull();
    const first = await loadEmojiCatalog();
    const second = await loadEmojiCatalog();
    expect(first.length).toBeGreaterThan(1500);
    expect(second).toBe(first);
    expect(getCachedEmojiCatalog()).toBe(first);
  });

  it('ranks exact name matches above prefix and description matches and boosts recents', async () => {
    const catalog = await loadEmojiCatalog();
    const smileHits = searchEmojis(catalog, 'smile', { limit: 5 });
    expect(smileHits[0]?.names).toContain('smile');

    const rocketHits = searchEmojis(catalog, 'rock', { limit: 5 });
    expect(rocketHits.some(e => e.emoji === '🚀')).toBe(true);

    const plusOneHits = searchEmojis(catalog, '+1', { limit: 3 });
    expect(plusOneHits[0]?.emoji).toBe('👍');

    const boosted = searchEmojis(catalog, 'hand', {
      recentEmojis: ['🙌'],
      limit: 10
    });
    expect(boosted.some(e => e.emoji === '🙌')).toBe(true);
  });
});

describe('emojiCatalog — skin tones and localStorage', () => {
  it('applies Fitzpatrick modifiers cleanly across base, FE0F, and ZWJ emojis', () => {
    expect(supportsSkinTone('👍')).toBe(true);
    expect(supportsSkinTone('✌️')).toBe(true);
    expect(supportsSkinTone('👩‍💻')).toBe(true);
    expect(supportsSkinTone('🧑‍🤝‍🧑')).toBe(true);
    expect(supportsSkinTone('🚀')).toBe(false);
    expect(supportsSkinTone('👨‍👩‍👧‍👦')).toBe(false);
    expect(supportsSkinTone('🧠')).toBe(false);

    expect(applySkinTone('👍', 'medium-dark')).toBe('👍🏾');
    expect(applySkinTone('✌️', 'medium')).toBe('✌🏽');
    expect(applySkinTone('👩‍💻', 'dark')).toBe('👩🏿‍💻');
    expect(applySkinTone('🧑‍🤝‍🧑', 'light')).toBe('🧑🏻‍🤝‍🧑🏻');
    expect(applySkinTone('🚀', 'dark')).toBe('🚀');
    expect(applySkinTone('👍', 'default')).toBe('👍');
    expect(stripSkinToneModifiers('👍🏾')).toBe('👍');
  });

  it('persists skin tone and MRU recent emojis safely in localStorage', () => {
    expect(getStoredSkinTone()).toBe('default');
    setStoredSkinTone('medium-dark');
    expect(getStoredSkinTone()).toBe('medium-dark');

    localStorage.setItem(SKIN_TONE_STORAGE_KEY, 'invalid-tone');
    expect(getStoredSkinTone()).toBe('default');

    localStorage.setItem(RECENT_EMOJIS_STORAGE_KEY, '{bad-json');
    expect(getStoredRecentEmojis()).toEqual([]);

    recordRecentEmoji('🔥');
    recordRecentEmoji('🚀');
    recordRecentEmoji('🔥');
    expect(getStoredRecentEmojis()).toEqual(['🔥', '🚀']);

    for (let i = 0; i < MAX_RECENT_EMOJIS + 5; i += 1) {
      recordRecentEmoji(`e${i}`);
    }
    expect(getStoredRecentEmojis()).toHaveLength(MAX_RECENT_EMOJIS);

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => setStoredSkinTone('dark')).not.toThrow();
    expect(() => recordRecentEmoji('🎉')).not.toThrow();
  });
});

describe('emojiCatalog — viewport clamping', () => {
  it('places popover below caret when room exists, flips above near bottom, and clamps inside viewport', () => {
    const below = computeEmojiPopoverPosition(
      { left: 120, top: 100, right: 128, bottom: 120 },
      { width: 328, height: 360 },
      { width: 1280, height: 800 },
      8
    );
    expect(below).toEqual({ left: 120, top: 126, placement: 'bottom' });

    const flipped = computeEmojiPopoverPosition(
      { left: 1100, top: 720, right: 1108, bottom: 740 },
      { width: 328, height: 360 },
      { width: 1280, height: 800 },
      8
    );
    expect(flipped.placement).toBe('top');
    expect(flipped.left).toBe(1280 - 328 - 8);
    expect(flipped.top).toBe(720 - 360 - 6);

    const clampedSmall = computeEmojiPopoverPosition(
      { left: 2, top: 180, right: 8, bottom: 200 },
      { width: 328, height: 360 },
      { width: 400, height: 380 },
      8
    );
    expect(clampedSmall.left).toBe(8);
    expect(clampedSmall.top).toBe(12);
    expect(clampedSmall.top + 360).toBeLessThanOrEqual(380 - 8);
  });
});
