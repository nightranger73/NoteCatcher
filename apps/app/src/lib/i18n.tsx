import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import {
  DEFAULT_LOCALE,
  formatMessage,
  getEnglishCatalog,
  getLocaleInfo,
  isSupportedLocale,
  loadLocaleCatalog,
  type LocaleCode,
  type TranslationCatalog,
} from '@notecatcher/i18n';

const LOCALE_STORAGE_KEY = 'nc:locale:v1';

interface I18nContextValue {
  locale: LocaleCode;
  intlTag: string;
  catalog: TranslationCatalog;
  setLocale: (next: LocaleCode) => void;
  fmt: typeof formatMessage;
}

const I18nContext = createContext<I18nContextValue>({
  locale: DEFAULT_LOCALE,
  intlTag: getLocaleInfo(DEFAULT_LOCALE).intlTag,
  catalog: getEnglishCatalog(),
  setLocale: () => {},
  fmt: formatMessage,
});

function readInitialLocale(): LocaleCode {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isSupportedLocale(saved)) return saved;
  } catch {
    // ignore
  }
  return DEFAULT_LOCALE;
}

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<LocaleCode>(readInitialLocale);
  const [catalog, setCatalog] = useState<TranslationCatalog>(getEnglishCatalog);

  useEffect(() => {
    let cancelled = false;
    document.documentElement.lang = locale;
    void loadLocaleCatalog(locale, '/locales').then((loaded) => {
      if (!cancelled) setCatalog(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [locale]);

  const setLocale = useCallback((next: LocaleCode) => {
    setLocaleState(next);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  return (
    <I18nContext.Provider
      value={{
        locale,
        intlTag: getLocaleInfo(locale).intlTag,
        catalog,
        setLocale,
        fmt: formatMessage,
      }}
    >
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
