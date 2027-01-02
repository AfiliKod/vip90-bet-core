import { useTranslation } from '../i18n';
import { Icon, cx } from '../ds';
import { LOCALE_NAMES, LOCALE_ORDER } from './locales.js';

export default function LanguageSelect({ className, id = 'shell-language' }) {
  const { t, locale, setLocale, locales } = useTranslation();
  const ordered = LOCALE_ORDER.filter(l => locales.includes(l));
  return (
    <div className={cx('relative flex items-center', className)}>
      <label htmlFor={id} className="ds-sr-only">{t('common.languageSwitcher.label')}</label>
      <Icon name="language" size={18} className="absolute left-2.5 text-ds-text-3 pointer-events-none" />
      <select
        id={id}
        value={locale}
        onChange={e => setLocale(e.target.value)}
        lang={locale}
        className="h-9 max-w-[9.5rem] pl-8 pr-2 rounded-ds-sm bg-ds-surface border border-ds-border text-sm font-semibold text-ds-text-2 hover:text-ds-text hover:border-ds-border-strong focus:border-ds-focus focus:outline-none truncate"
        data-testid="language-select"
      >
        {ordered.map(code => <option key={code} value={code} lang={code}>{LOCALE_NAMES[code] || code}</option>)}
      </select>
    </div>
  );
}
