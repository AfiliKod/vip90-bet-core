import { create } from 'zustand';

/**
 * BrandingInjector'ın doldurduğu, Navbar gibi bileşenlerin okuduğu paylaşılan
 * marka durumu (A3). Değer yoksa alanlar null kalır — okuyan taraf kendi
 * nötr varsayılanına düşer. legalEntity, /api/branding'in döndüğü
 * Tenant.legalEntity alanıdır (yasal unvan, sicil no, adres).
 */
// Build-time fallback (VITE_SITE_NAME) for static previews served without the
// API. The operator's branding.siteName from /api/branding always wins.
const FALLBACK_SITE_NAME = (import.meta.env?.VITE_SITE_NAME || '').trim() || null;

export const useBrandingStore = create((set) => ({
  siteName: FALLBACK_SITE_NAME,
  logo: null,
  legalEntity: null,
  geoipAttribution: false,
  loaded: false,
  setBranding: (values, { legalEntity = null, geoipAttribution = false } = {}) => set({
    siteName: values.siteName || FALLBACK_SITE_NAME,
    logo: values.logo || null,
    legalEntity: legalEntity || null,
    geoipAttribution: Boolean(geoipAttribution),
    loaded: true,
  }),
}));
