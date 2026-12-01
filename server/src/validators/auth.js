import { z } from 'zod';

// F1: tg_/google_/web3_ önekleri harici giriş hesaplarına ayrılmıştır (admin ve yerel kayıt ortak).
export const RESERVED_USERNAME_PREFIXES = ['tg_', 'google_', 'web3_'];
export const notReservedUsername = (v) => !RESERVED_USERNAME_PREFIXES.some((p) => String(v).toLowerCase().startsWith(p));
export const RESERVED_USERNAME_MESSAGE = 'Kullanıcı adı "tg_", "google_" veya "web3_" ile başlayamaz (ayrılmış önek)';

export const registerSchema = z.object({
  username:   z.string().min(3).max(30).regex(/^[a-zA-Z0-9_]+$/, 'Kullanıcı adı sadece harf, rakam ve _ içerebilir')
    .refine(notReservedUsername, RESERVED_USERNAME_MESSAGE),
  email:      z.string().email().max(100),
  password:   z.string().min(8).max(128).regex(/[A-Z]/, 'En az 1 büyük harf').regex(/[0-9]/, 'En az 1 rakam'),
  referredBy: z.string().min(3).max(30).optional(),
  // Slikair payment için opsiyonel alanlar (admin tarafından zorunlu kılınabilir)
  phone:        z.string().min(7).max(20).optional().nullable(),
  dateOfBirth:  z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  // KVKK + Terms consent
  acceptedTerms:  z.literal(true, { errorMap: () => ({ message: 'Kullanım koşullarını kabul etmelisiniz' }) }),
  acceptedKvkk:   z.literal(true, { errorMap: () => ({ message: 'KVKK aydınlatma metnini kabul etmelisiniz' }) }),
  // 18+ beyanı (2026-10-08). Opsiyonel: üçüncü taraf istemciler (API) eski
  // gövde gönderebiliyor; beyan yoksa hesap yine açılır ama casino oyunlarına
  // erişemez (bkz. middleware/ageGate.js + POST /auth/age-confirm).
  ageConfirmed:   z.boolean().optional(),
  consentVersion: z.string().min(1).max(20).optional(),
  // Turnstile (Phase B8)
  turnstileToken: z.string().optional(),
});

/**
 * 18+ kapısının açılması (2026-10-08). `confirmed` beyan, `dateOfBirth`
 * ise doğrulamadır: 18 yaş altını kanıtlıyorsa 422 AGE_NOT_ELIGIBLE.
 */
export const ageConfirmSchema = z.object({
  confirmed:   z.literal(true, { errorMap: () => ({ message: '18 yaşından büyük olduğunu onaylamalısın' }) }),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tarih YYYY-AA-GG olmalı').optional().nullable(),
});

export const loginSchema = z.object({
  username:       z.string().min(1).max(100),
  password:       z.string().min(1).max(200),
  turnstileToken: z.string().optional(),
});

export const twoFactorLoginSchema = z.object({
  challengeToken: z.string().min(20),
  token:          z.string().min(6).max(20),
});

export const emailVerifySchema = z.object({
  token: z.string().min(10).max(200),
});

export const resendVerificationSchema = z.object({
  email: z.string().email(),
});

export const passwordResetRequestSchema = z.object({
  email:           z.string().email(),
  turnstileToken:  z.string().optional(),
});

export const passwordResetConfirmSchema = z.object({
  token:       z.string().min(10),
  newPassword: z.string().min(8).max(128).regex(/[A-Z]/).regex(/[0-9]/),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword:     z.string().min(8).max(128).regex(/[A-Z]/).regex(/[0-9]/),
});

export const changeEmailSchema = z.object({
  password: z.string().min(1),
  newEmail: z.string().email(),
});

export const dataExportRequestSchema = z.object({
  password: z.string().min(1),
});

export const accountDeletionRequestSchema = z.object({
  password:   z.string().min(1),
  confirm:    z.literal(true),
});

// P6 — Web3 cüzdan girişi
export const walletNonceSchema = z.object({
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Geçersiz Ethereum adresi'),
  // The wallet's chain, written into the sign-in message (EIP-4361 `Chain ID`); default 1.
  chainId: z.number().int().positive().optional(),
});

// P5 — Sosyal giriş: hesaba bağlama gövdesi (OAuth callback'leri GET
// query-param tabanlı olduğu için ayrı bir "link" şeması yeterli)
export const linkGoogleSchema = z.object({
  code: z.string().min(1),
  state: z.string().min(1),
});

export const linkTelegramSchema = z.object({
  id: z.string().min(1),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  username: z.string().optional(),
  photo_url: z.string().optional(),
  auth_date: z.string().min(1),
  hash: z.string().min(1),
  state: z.string().min(1),
});

export const walletAuthSchema = z.object({
  address:   z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Geçersiz Ethereum adresi'),
  signature: z.string().min(1),
  message:   z.string().min(1),
  walletType: z.enum(['metamask', 'walletconnect', 'coinbase', 'injected', 'unknown']).optional(),
  chainId:   z.number().int().optional(),
});