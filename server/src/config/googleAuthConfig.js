/**
 * Google ile giriş ayarları: DB (sır şifreli) > env > varsayılan.
 * Panel: Settings → Modules → Google Login kartı. 30 sn TTL cache; admin
 * güncellemesinde anında geçersiz olur.
 *
 * `enabled` kartın başlık anahtarıdır; varsayılanı 'true' — yalnız .env ile
 * yapılandırılmış kurulumlar eskisi gibi çalışır. Giriş, anahtar açık VE
 * istemci kimliği + sırrı tanımlıysa etkindir.
 */
import { createSecretSettingsStore, mongoLoad, mongoSave } from './secretSettingsStore.js';
import { decryptSecret, decryptSensitive, encryptSensitive, isEncryptedSecret } from '../utils/secretCrypto.js';
import { getTenancyMode } from './tenancy.js';
import { getTenantBaseUrl } from '../tenancy/tenantBaseUrl.js';

const decryptCredential = value => (isEncryptedSecret(value) ? decryptSensitive(value) : decryptSecret(value));

export const GOOGLE_AUTH_FIELDS = [
  { name: 'enabled', env: 'GOOGLE_LOGIN_ENABLED', default: 'true' },
  { name: 'clientId', env: 'GOOGLE_CLIENT_ID' },
  { name: 'clientSecret', env: 'GOOGLE_CLIENT_SECRET', secret: true },
  { name: 'redirectUri', env: 'GOOGLE_REDIRECT_URI' },
];

export function createGoogleAuthConfigStore(deps = {}) {
  return createSecretSettingsStore({
    prefix: 'googleAuth',
    fields: GOOGLE_AUTH_FIELDS,
    load: mongoLoad,
    save: mongoSave,
    encrypt: encryptSensitive,
    decrypt: decryptCredential,
    ...deps,
  });
}

export const googleAuthConfig = createGoogleAuthConfigStore();

/**
 * Redirect URI boşsa birincil frontend adresinden türetilir
 * (CLIENT_URL'deki ilk origin + /api/auth/google/callback).
 */
export function defaultRedirectUri(env = process.env) {
  const origin = (env.CLIENT_URL || 'http://localhost:5173').split(',')[0].trim().replace(/\/+$/, '');
  return `${origin}/api/auth/google/callback`;
}

/**
 * Redirect URI used when none is configured. Multi mode: the requesting tenant's primary
 * domain, never the platform's CLIENT_URL (Google would return the player to another host,
 * whose tenant then refuses the OAuth state); null when the tenant has no verified primary
 * domain. Single mode: `defaultRedirectUri` (unchanged).
 */
export async function resolveDefaultRedirectUri(env = process.env, { tenantBaseUrl = getTenantBaseUrl } = {}) {
  if (getTenancyMode(env) !== 'multi') return defaultRedirectUri(env);
  try {
    return `${await tenantBaseUrl()}/api/auth/google/callback`;
  } catch {
    return null;
  }
}

/** { enabled, clientId, clientSecret, redirectUri, active } — active: giriş kullanılabilir mi. */
export async function getGoogleAuthSettings(store = googleAuthConfig, env = process.env, deps = {}) {
  const c = await store.getAll();
  const enabled = c.enabled !== 'false';
  const redirectUri = c.redirectUri || await resolveDefaultRedirectUri(env, deps);
  return {
    enabled,
    clientId: c.clientId,
    clientSecret: c.clientSecret,
    redirectUri,
    active: enabled && Boolean(c.clientId && c.clientSecret && redirectUri),
  };
}
