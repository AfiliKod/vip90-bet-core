import { useTranslation } from './I18nProvider.jsx';

/**
 * i18n sözleşmesinin kanıtı: bu bileşen yalnızca `useTranslation()` üzerinden
 * render olur, iki dilde de doğru etiketlerle çalışır (bkz. core.test.js).
 * Site genelinde mount etmek U2'nin (tam metin taşıma) kapsamı.
 *
 * Buton grubu yerine `<select>`: ileride daha fazla dil eklendiğinde
 * (`i18n/dictionaries/` altına yeni bir dosya + `index.js`'e kayıt) bu
 * bileşende hiçbir değişiklik gerekmez, `locales` dizisi büyüdükçe
 * dropdown kendiliğinden büyür.
 */
export default function LanguageSwitcher() {
  const { t, locale, setLocale, locales } = useTranslation();
  // Globe ikonu + kod: mobil üst menüde de (sm altı) görünür; ikon dil
  // seçiminin yerini dil bilmeyen kullanıcıya da tanıtır. Seçim `<select>`
  // üstünde kalır ki mobilde işletim sisteminin yerel seçicisi açılsın.
  return (
    <label className="relative flex items-center gap-0.5 h-8 rounded-full border border-white/10 pl-1.5 pr-1 text-text-2 hover:text-text-1 hover:border-primary/40 focus-within:border-primary/40 transition cursor-pointer">
      <span aria-hidden="true" className="material-symbols-outlined !text-[17px] pointer-events-none">language</span>
      <select
        aria-label={t('common.languageSwitcher.label')}
        value={locale}
        onChange={(e) => setLocale(e.target.value)}
        className="appearance-none bg-transparent text-xs font-bold text-inherit pr-0.5 cursor-pointer focus:outline-none"
      >
        {locales.map((code) => (
          <option key={code} value={code} className="bg-bg-card text-text-1">
            {code.toUpperCase()}
          </option>
        ))}
      </select>
    </label>
  );
}
