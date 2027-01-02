/** Native language names: readable whatever the current UI language is. */
export const LOCALE_NAMES = Object.freeze({
  en: 'English', pt: 'Português (BR)', es: 'Español', tr: 'Türkçe',
  de: 'Deutsch', ja: '日本語', ko: '한국어', th: 'ไทย',
});

/** Test languages first (en, pt-BR, es), then the rest of the base. */
export const LOCALE_ORDER = Object.freeze(['en', 'pt', 'es', 'tr', 'de', 'ja', 'ko', 'th']);
