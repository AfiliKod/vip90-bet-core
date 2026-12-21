import { z } from 'zod';

// IBAN check (ISO 13616): two-letter country code, two check digits, up to 30
// alphanumerics, and the mod-97 checksum. Any country; no country is assumed.
export function isValidIBAN(iban) {
  if (!iban || typeof iban !== 'string') return false;
  const cleaned = iban.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(cleaned)) return false;
  // mod-97: move the first 4 characters to the end, letters become 10..35
  const rearranged = cleaned.slice(4) + cleaned.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const digits = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

export const depositSchema = z.object({
  amount: z.number().min(10).max(50000),
});

export const withdrawSchema = z.object({
  amount: z.number().min(20).max(50000),
  iban: z.string()
    .transform(s => s.replace(/\s+/g, '').toUpperCase())
    .refine(isValidIBAN, { message: 'Geçersiz IBAN (ülke kodu + kontrol hanesi, mod-97)' }),
  fullName: z.string().min(3).max(100),
  confirmForfeit: z.boolean().optional().default(false),
});