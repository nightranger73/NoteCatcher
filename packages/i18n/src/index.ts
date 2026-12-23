import enCatalog from '../locales/en.json';

export type LocaleCode = 'en' | 'it' | 'fr' | 'de' | 'es' | 'pt' | 'zh' | 'ko';
export type TranslationCatalog = typeof enCatalog;

export interface LocaleInfo {
  code: LocaleCode;
  nativeName: string;
  englishName: string;
  intlTag: string;
}

export const DEFAULT_LOCALE: LocaleCode = 'en';

export const SUPPORTED_LOCALES: readonly LocaleInfo[] = [
  { code: 'en', nativeName: 'English', englishName: 'English', intlTag: 'en-US' },
  { code: 'it', nativeName: 'Italiano', englishName: 'Italian', intlTag: 'it-IT' },
  { code: 'fr', nativeName: 'Français', englishName: 'French', intlTag: 'fr-FR' },
  { code: 'de', nativeName: 'Deutsch', englishName: 'German', intlTag: 'de-DE' },
  { code: 'es', nativeName: 'Español', englishName: 'Spanish', intlTag: 'es-ES' },
  { code: 'pt', nativeName: 'Português', englishName: 'Portuguese', intlTag: 'pt-PT' },
  { code: 'zh', nativeName: '中文', englishName: 'Chinese', intlTag: 'zh-CN' },
  { code: 'ko', nativeName: '한국어', englishName: 'Korean', intlTag: 'ko-KR' },
] as const;

const LOCALE_LOADERS: Record<LocaleCode, () => Promise<{ default: TranslationCatalog }>> = {
  en: async () => ({ default: enCatalog }),
  it: () => import('../locales/it.json'),
  fr: () => import('../locales/fr.json'),
  de: () => import('../locales/de.json'),
  es: () => import('../locales/es.json'),
  pt: () => import('../locales/pt.json'),
  zh: () => import('../locales/zh.json'),
  ko: () => import('../locales/ko.json'),
};

const catalogCache = new Map<LocaleCode, TranslationCatalog>([['en', enCatalog]]);

export function isSupportedLocale(value: string | null | undefined): value is LocaleCode {
  return SUPPORTED_LOCALES.some((item) => item.code === value);
}

export function normalizeLocale(raw?: string | null): LocaleCode {
  if (!raw) return DEFAULT_LOCALE;
  const base = raw.toLowerCase().split(/[-_]/)[0] ?? '';
  return isSupportedLocale(base) ? base : DEFAULT_LOCALE;
}

export function getLocaleInfo(code: LocaleCode): LocaleInfo {
  return SUPPORTED_LOCALES.find((l) => l.code === code) ?? SUPPORTED_LOCALES[0]!;
}

export function getEnglishCatalog(): TranslationCatalog {
  return enCatalog;
}

/**
 * Loads an external locale JSON file (dynamically split or fetched from custom external URL),
 * falling back to English for any missing entry.
 */
export async function loadLocaleCatalog(
  locale: LocaleCode,
  externalBaseUrl?: string,
): Promise<TranslationCatalog> {
  if (!externalBaseUrl) {
    const cached = catalogCache.get(locale);
    if (cached) return cached;
  }

  if (externalBaseUrl && typeof fetch === 'function') {
    try {
      const url = `${externalBaseUrl.replace(/\/$/, '')}/${locale}.json`;
      const res = await fetch(url);
      if (res.ok) {
        const json = (await res.json()) as Partial<TranslationCatalog>;
        const merged = mergeWithFallback(enCatalog, json);
        catalogCache.set(locale, merged);
        return merged;
      }
    } catch {
      // Fallback to bundled external JSON module below
    }
  }

  const loader = LOCALE_LOADERS[locale] ?? LOCALE_LOADERS.en;
  const mod = await loader();
  const merged = mergeWithFallback(enCatalog, mod.default);
  catalogCache.set(locale, merged);
  return merged;
}

function mergeWithFallback(
  fallback: TranslationCatalog,
  override: Partial<TranslationCatalog>,
): TranslationCatalog {
  return {
    app: { ...fallback.app, ...(override.app ?? {}) },
    sidebar: { ...fallback.sidebar, ...(override.sidebar ?? {}) },
    editor: { ...fallback.editor, ...(override.editor ?? {}) },
    settings: { ...fallback.settings, ...(override.settings ?? {}) },
    pdf: { ...fallback.pdf, ...(override.pdf ?? {}) },
    extension: { ...fallback.extension, ...(override.extension ?? {}) },
  };
}

export function formatMessage(
  template: string,
  vars?: Record<string, string | number>,
): string {
  if (!vars) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (_match, key: string) =>
    key in vars ? String(vars[key]) : `{${key}}`,
  );
}
