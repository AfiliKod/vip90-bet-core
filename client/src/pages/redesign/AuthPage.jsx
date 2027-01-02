import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from '../../i18n';
import api from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import { useTurnstile } from '../../components/TurnstileWidget';
import { LEGAL_VERSION } from '../../data/legalContent';
import { PageContainer, Card, Tabs, TabPanel, Input, Button, StatusMessage, Badge, IconButton } from '../../ds';
import { normalizeApiError, errorMessageKey } from '../../features/apiErrors.js';
import { validateNewPassword } from '../../features/account/accountModel.js';
import { safeRedirect, validateUsername, validateEmail, failedFields } from '../../features/account/authModel.js';

function PasswordInput({ id, label, value, onChange, error, hint, autoComplete }) {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input id={id} type={show ? 'text' : 'password'} label={label} value={value} onChange={onChange} error={error} hint={hint} autoComplete={autoComplete} required inputClassName="pr-12" />
      <IconButton
        icon={show ? 'visibility_off' : 'visibility'}
        label={show ? t('auth.hidePassword') : t('auth.showPassword')}
        size="sm"
        className="absolute right-1 top-[30px]"
        onClick={() => setShow(s => !s)}
        aria-pressed={show}
        aria-controls={id}
      />
    </div>
  );
}

function Check({ id, checked, onChange, children, error }) {
  return (
    <div>
      <div className="flex items-start gap-3">
        <input id={id} type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-err` : undefined} className="mt-0.5 w-5 h-5 shrink-0 accent-[var(--ds-accent)]" />
        <label htmlFor={id} className="text-sm text-ds-text-2">{children}</label>
      </div>
      {error && <p id={`${id}-err`} role="alert" className="mt-1 ml-8 text-xs font-semibold text-ds-danger">{error}</p>}
    </div>
  );
}

function errorText(t, err) {
  const n = normalizeApiError(err);
  if (n.code === 'INVALID_2FA') return t('auth.invalidTwoFactor');
  if (n.status === 401) return t('auth.invalidCredentials');
  if (n.kind === 'rateLimited') return t('auth.tooManyAttempts');
  return t(errorMessageKey(n));
}

/**
 * Login, 2FA and registration on the existing contracts (authStore →
 * POST /api/auth/login, /auth/2fa/login, /auth/register). Social and wallet
 * sign-in are not offered here: they need external services that the demo
 * does not connect (see docs/DEMO.md).
 */
export default function AuthPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get('tab') === 'register' ? 'register' : 'login';
  const redirect = safeRedirect(searchParams.get('redirect'));
  const { login, register, completeTwoFactor } = useAuthStore();
  const turnstile = useTurnstile();

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { tone, text }
  const [challenge, setChallenge] = useState(null);
  const [code, setCode] = useState('');
  const [unverified, setUnverified] = useState(null); // { email, devUrl }
  const [loginForm, setLoginForm] = useState({ username: '', password: '' });
  const [reg, setReg] = useState({ username: '', email: '', password: '', terms: false, privacy: false, age: false });
  const [errors, setErrors] = useState({});

  const done = user => navigate(user?.role === 'admin' ? '/admin' : redirect, { replace: true });
  const switchTab = id => {
    setMessage(null); setErrors({}); setUnverified(null);
    setSearchParams(prev => { const n = new URLSearchParams(prev); if (id === 'register') n.set('tab', 'register'); else n.delete('tab'); return n; }, { replace: true });
  };

  async function onLogin(e) {
    e.preventDefault();
    const next = {};
    if (!loginForm.username.trim()) next.username = t('account.security.required');
    if (!loginForm.password) next.password = t('account.security.required');
    setErrors(next); setMessage(null);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      const user = await login(loginForm.username.trim(), loginForm.password, turnstile.token);
      if (user?.requires2fa) { setChallenge(user.challengeToken); return; }
      done(user);
    } catch (err) {
      turnstile.reset();
      const body = err?.response?.data?.error;
      if (err?.response?.status === 403 && body?.code === 'EMAIL_NOT_VERIFIED') {
        setUnverified({ email: body.details?.email || null });
      } else {
        setMessage({ tone: 'danger', text: errorText(t, err) });
      }
    } finally { setBusy(false); }
  }

  async function onTwoFactor(e) {
    e.preventDefault();
    if (!code.trim()) { setErrors({ code: t('account.security.required') }); return; }
    setBusy(true); setMessage(null);
    try { done(await completeTwoFactor(challenge, code.trim())); }
    catch (err) { setMessage({ tone: 'danger', text: errorText(t, err) }); }
    finally { setBusy(false); }
  }

  async function onRegister(e) {
    e.preventDefault();
    const next = {};
    const u = validateUsername(reg.username); if (u) next.username = t(u);
    const m = validateEmail(reg.email); if (m) next.email = t(m);
    const p = validateNewPassword(reg.password); if (p) next.password = t(p);
    if (!reg.terms) next.terms = t('authx.rule.consent');
    if (!reg.privacy) next.privacy = t('authx.rule.consent');
    if (!reg.age) next.age = t('authx.rule.age');
    setErrors(next); setMessage(null);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      const data = await register(reg.username, reg.email.trim(), reg.password,
        { acceptedTerms: true, acceptedKvkk: true, consentVersion: LEGAL_VERSION }, undefined,
        { ageConfirmed: true, turnstileToken: turnstile.token || undefined });
      if (data?.accessToken) { done(data.user); return; }
      setUnverified({ email: reg.email.trim(), devUrl: import.meta.env.DEV ? data?.devVerifyUrl : null });
    } catch (err) {
      turnstile.reset();
      const fields = failedFields(err?.response?.data);
      if (fields.length) {
        const map = {};
        for (const f of fields) map[f] = t(`authx.field.${['username', 'email', 'password'].includes(f) ? f : 'other'}`);
        setErrors(map);
        setMessage({ tone: 'danger', text: t('auth.invalidRegistrationInfo') });
      } else {
        const code = normalizeApiError(err).code;
        setMessage({ tone: 'danger', text: code === 'USER_EXISTS' ? t('authx.exists') : errorText(t, err) });
      }
    } finally { setBusy(false); }
  }

  async function resend() {
    if (!unverified?.email) return;
    try { await api.post('/auth/resend-verification', { email: unverified.email }); setMessage({ tone: 'success', text: t('authx.resent') }); }
    catch { setMessage({ tone: 'danger', text: t('auth.resendFailed') }); }
  }

  const tabs = [{ id: 'login', label: t('auth.login') }, { id: 'register', label: t('authx.createAccount') }];

  return (
    <PageContainer narrow className="max-w-md">
      <Card className="p-5 sm:p-7">
        <Badge tone="warning" icon="info">{t('shell.demo.banner')}</Badge>
        <h1 className="mt-4 text-2xl font-semibold text-ds-text">{challenge ? t('authx.twoFactorTitle') : tab === 'register' ? t('authx.registerTitle') : t('authx.loginTitle')}</h1>
        <p className="mt-1 mb-5 text-sm text-ds-text-2">{t('authx.fictitiousOnly')}</p>

        {unverified ? (
          <div className="flex flex-col gap-4">
            <StatusMessage tone="info" title={t('authx.verifyTitle')} live>{t('auth.emailNotVerified')}</StatusMessage>
            {unverified.devUrl && <a href={unverified.devUrl} className="text-sm font-semibold text-ds-accent underline underline-offset-4">{t('auth.devLink')}</a>}
            {unverified.email && <Button variant="secondary" onClick={resend}>{t('auth.resendVerification')}</Button>}
            {message && <StatusMessage tone={message.tone} live>{message.text}</StatusMessage>}
            <Button variant="ghost" onClick={() => { setUnverified(null); switchTab('login'); }}>{t('authx.backToLogin')}</Button>
          </div>
        ) : challenge ? (
          <form onSubmit={onTwoFactor} noValidate className="flex flex-col gap-4">
            <p className="text-sm text-ds-text-2">{t('auth.twoFactorPrompt')}</p>
            <Input id="tfa-code" label={t('auth.twoFactorCode')} value={code} onChange={e => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" error={errors.code} required />
            <div aria-live="polite">{message && <StatusMessage tone={message.tone}>{message.text}</StatusMessage>}</div>
            <Button type="submit" block loading={busy}>{t('auth.verify')}</Button>
          </form>
        ) : (
          <>
            <Tabs tabs={tabs} value={tab} onChange={switchTab} label={t('authx.tabsLabel')} idPrefix="auth" />
            <TabPanel id="login" idPrefix="auth" active={tab === 'login'}>
              <form onSubmit={onLogin} noValidate className="flex flex-col gap-4" data-testid="login-form">
                <Input id="login-username" label={t('auth.username')} autoComplete="username" value={loginForm.username} onChange={e => setLoginForm(f => ({ ...f, username: e.target.value }))} error={errors.username} required />
                <PasswordInput id="login-password" label={t('auth.password')} autoComplete="current-password" value={loginForm.password} onChange={e => setLoginForm(f => ({ ...f, password: e.target.value }))} error={errors.password} />
                <div className="-mt-2 text-right"><Link to="/forgot-password" className="text-sm text-ds-text-2 hover:text-ds-text underline-offset-4 hover:underline">{t('auth.forgotPassword')}</Link></div>
                {turnstile.widget}
                <div aria-live="polite">{message && <StatusMessage tone={message.tone}>{message.text}</StatusMessage>}</div>
                <Button type="submit" block loading={busy} disabled={turnstile.blocked}>{t('auth.login')}</Button>
              </form>
            </TabPanel>
            <TabPanel id="register" idPrefix="auth" active={tab === 'register'}>
              <form onSubmit={onRegister} noValidate className="flex flex-col gap-4" data-testid="register-form">
                <Input id="reg-username" label={t('auth.username')} hint={t('authx.usernameHint')} autoComplete="username" value={reg.username} onChange={e => setReg(r => ({ ...r, username: e.target.value }))} error={errors.username} required />
                <Input id="reg-email" type="email" label={t('auth.email')} hint={t('authx.emailHint')} autoComplete="email" value={reg.email} onChange={e => setReg(r => ({ ...r, email: e.target.value }))} error={errors.email} required />
                <PasswordInput id="reg-password" label={t('auth.password')} hint={t('account.security.hint')} autoComplete="new-password" value={reg.password} onChange={e => setReg(r => ({ ...r, password: e.target.value }))} error={errors.password} />
                <fieldset className="flex flex-col gap-3">
                  <legend className="ds-sr-only">{t('authx.consentsLegend')}</legend>
                  <Check id="reg-terms" checked={reg.terms} onChange={v => setReg(r => ({ ...r, terms: v }))} error={errors.terms}>
                    {t('auth.acceptTermsLabel')} <Link to="/legal/terms" className="text-ds-accent underline underline-offset-2">{t('auth.acceptTermsLink')}</Link>
                  </Check>
                  <Check id="reg-privacy" checked={reg.privacy} onChange={v => setReg(r => ({ ...r, privacy: v }))} error={errors.privacy}>
                    {t('auth.acceptKvkkLabel')} <Link to="/legal/privacy" className="text-ds-accent underline underline-offset-2">{t('auth.acceptKvkkLink')}</Link>
                  </Check>
                  <Check id="reg-age" checked={reg.age} onChange={v => setReg(r => ({ ...r, age: v }))} error={errors.age}>{t('auth.ageConfirm')}</Check>
                </fieldset>
                {turnstile.widget}
                <div aria-live="polite">{message && <StatusMessage tone={message.tone}>{message.text}</StatusMessage>}</div>
                <Button type="submit" block loading={busy} disabled={turnstile.blocked}>{t('authx.createAccount')}</Button>
              </form>
            </TabPanel>
          </>
        )}
      </Card>
    </PageContainer>
  );
}
