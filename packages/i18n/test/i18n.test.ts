import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  formatMessage,
  getEnglishCatalog,
  loadLocaleCatalog,
  normalizeLocale,
} from '../src/index.ts';

function flattenKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...flattenKeys(v as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

describe('@notecatcher/i18n', () => {
  it('defaults to English and normalizes language tags', () => {
    expect(DEFAULT_LOCALE).toBe('en');
    expect(SUPPORTED_LOCALES.map((l) => l.code)).toEqual([
      'en',
      'it',
      'fr',
      'de',
      'es',
      'pt',
      'zh',
      'ko',
    ]);
    expect(normalizeLocale('it-IT')).toBe('it');
    expect(normalizeLocale('zh-Hans-CN')).toBe('zh');
    expect(normalizeLocale('ko_KR')).toBe('ko');
    expect(normalizeLocale('ja-JP')).toBe('en');
  });

  it('has complete, non-empty external JSON translations for all 8 languages', async () => {
    const en = getEnglishCatalog();
    const expectedKeys = flattenKeys(en as unknown as Record<string, unknown>);

    for (const locale of SUPPORTED_LOCALES) {
      const cat = await loadLocaleCatalog(locale.code);
      const keys = flattenKeys(cat as unknown as Record<string, unknown>);
      expect(keys).toEqual(expectedKeys);
      for (const section of Object.values(cat)) {
        for (const val of Object.values(section)) {
          expect(typeof val).toBe('string');
          expect((val as string).trim().length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('formats placeholder variables cleanly', () => {
    expect(formatMessage('Saved to {target} with {count} images!', { target: 'Drive', count: 3 })).toBe(
      'Saved to Drive with 3 images!',
    );
  });
});
