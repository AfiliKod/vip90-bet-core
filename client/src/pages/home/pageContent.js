/**
 * Ana sayfa "sayfa ve blok düzenleyici" saf mantığı (A4).
 *
 * HomePage.jsx sabit sırayla 7 bölüm render eder (hero, quickNav,
 * inhouseGames, sportsBets, liveBets, features, bottomCta).
 * Admin panelinden bu sıra değiştirilebilir/bölümler gizlenebilir, kampanya
 * banner'ları (PROMO_SLIDES) yeniden sıralanabilir/metni değiştirilebilir.
 *
 * Sunucu tek bir Setting satırında (`page.home`, JSON) { sectionOrder,
 * banners } tutar — override yoksa (boş/eksik) burada tanımlı varsayılanlara
 * düşülür, sayfa hiçbir zaman bozuk/boş görünmez.
 */

// The landing page (`/`, landingSections.js) renders hero, liveBets,
// casinoGames, sportsBets, tournaments and inhouseGames in this order unless
// the admin saved another one; the casino page (`/casino`) uses hero and
// inhouseGames.
export const DEFAULT_SECTION_ORDER = [
  'hero', 'liveBets', 'casinoGames', 'sportsBets', 'tournaments', 'inhouseGames', 'quickNav', 'features', 'bottomCta',
];

// Sections added after admins could already save an order. A saved order
// from before `hiddenSections` existed cannot say whether one of these was
// hidden, so it was not: it is shown at its default position.
export const LATE_SECTIONS = ['tournaments'];

// Admin panelindeki (Slider Düzenleme Aracı) bölüm etiketleri — i18n'e
// bağlı olduğundan (dil değişince Türkçe'de takılı kalmasın) sabit obje
// değil, `t` enjekte edilen bir fonksiyon (bkz. promoSlides.js'teki AYNI desen).
export function getSectionLabel(t, id) {
  const key = {
    hero: 'admin.pages.sections.hero',
    quickNav: 'admin.pages.sections.quickNav',
    inhouseGames: 'admin.pages.sections.inhouseGames',
    sportsBets: 'admin.pages.sections.sportsBets',
    liveBets: 'admin.pages.sections.liveBets',
    casinoGames: 'admin.pages.sections.casinoGames',
    tournaments: 'admin.pages.sections.tournaments',
    features: 'admin.pages.sections.features',
    bottomCta: 'admin.pages.sections.bottomCta',
  }[id];
  return key ? t(key) : id;
}

/**
 * Turns the saved (or missing/invalid) sectionOrder into a safe array.
 * Unknown ids are dropped; if no valid id is left (e.g. nothing saved) the
 * full default order is used, so the page is never empty.
 *
 * A section missing from a saved order is hidden only if the admin hid it.
 * `hiddenSections` (saved by the editor since 1.11.0) lists those; any other
 * missing section is new and goes in after the section that precedes it in
 * DEFAULT_SECTION_ORDER. Without `hiddenSections` (an older save) only
 * LATE_SECTIONS are treated as new.
 */
export function resolveSectionOrder(order, hiddenSections) {
  if (!Array.isArray(order)) return DEFAULT_SECTION_ORDER;
  const valid = order.filter((id, i) => DEFAULT_SECTION_ORDER.includes(id) && order.indexOf(id) === i);
  if (!valid.length) return DEFAULT_SECTION_ORDER;
  const hidden = Array.isArray(hiddenSections) ? hiddenSections : null;
  const isNew = id => !valid.includes(id) && (hidden ? !hidden.includes(id) : LATE_SECTIONS.includes(id));
  const out = [...valid];
  DEFAULT_SECTION_ORDER.forEach((id, i) => {
    if (!isNew(id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.indexOf(DEFAULT_SECTION_ORDER[j]);
      if (k !== -1) { at = k + 1; break; }
    }
    out.splice(at, 0, id);
  });
  return out;
}

/**
 * `baseBanners` (koddaki PROMO_SLIDES — görsel/gradient/accent'in tek
 * doğruluk kaynağı) ile admin'in sıralama+metin override'larını birleştirir.
 * Override yoksa ya da hiç tanınan id kalmazsa baseBanners'ın tamamı,
 * orijinal sırasıyla döner.
 */
export function resolveBanners(baseBanners, overrides) {
  if (!Array.isArray(overrides) || !overrides.length) return baseBanners;
  const baseById = Object.fromEntries(baseBanners.map(b => [b.id, b]));
  const out = [];
  for (const o of overrides) {
    const base = baseById[o.id];
    if (!base) continue; // bilinmeyen/silinmiş banner id'si sessizce atlanır
    out.push({
      ...base,
      title: o.title?.trim() || base.title,
      desc: o.desc?.trim() || base.desc,
      cta: o.cta?.trim() || base.cta,
      image: o.image?.trim() || base.image,
    });
  }
  return out.length ? out : baseBanners;
}
