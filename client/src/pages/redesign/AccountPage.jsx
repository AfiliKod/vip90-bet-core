import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from '../../i18n';
import { useFormatters } from '../../i18n/useFormatters.jsx';
import api from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import { useDemoEnvironment } from '../../features/demoEnvironment.js';
import {
  PageContainer, PageHeader, Tabs, TabPanel, Card, Button, Input, Select, StatusMessage, EmptyState, ErrorState, Pagination, Badge,
} from '../../ds';
import DemoBalance from '../../features/account/DemoBalance.jsx';
import TransactionList, { TransactionListSkeleton } from '../../features/account/TransactionList.jsx';
import PrivacyControls from '../../features/account/PrivacyControls.jsx';
import ResponsibleUsePanel from '../../features/help/ResponsibleUsePanel.jsx';
import { LOCALE_NAMES, LOCALE_ORDER } from '../../shell/locales.js';
import { normalizeApiError, errorMessageKey } from '../../features/apiErrors.js';
import { ACCOUNT_TABS, validateNewPassword } from '../../features/account/accountModel.js';
import { useAsync } from '../../features/useAsync.js';

const TX_PAGE_SIZE = 10;

function ProfileTab({ user }) {
  const { t } = useTranslation();
  const { formatDate } = useFormatters();
  const rows = [
    [t('account.profile.username'), user.username],
    [t('account.profile.email'), user.email || '—'],
    [t('account.profile.emailStatus'), user.emailVerified ? t('account.profile.verified') : t('account.profile.notVerified')],
    [t('account.profile.memberSince'), user.createdAt ? formatDate(user.createdAt) : '—'],
  ];
  return (
    <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr] items-start">
      <Card className="p-5">
        <h2 className="text-base font-semibold text-ds-text mb-4">{t('account.profile.title')}</h2>
        <dl className="divide-y divide-ds-border">
          {rows.map(([k, v]) => (
            <div key={k} className="grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-1 py-3">
              <dt className="text-sm text-ds-text-3">{k}</dt>
              <dd className="text-sm text-ds-text break-words" data-testid={k === t('account.profile.username') ? 'profile-username' : undefined}>{v}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <DemoBalance user={user} />
    </div>
  );
}

function PreferencesTab() {
  const { t, locale, setLocale } = useTranslation();
  const [state, setState] = useState({ status: 'idle', error: null });
  const options = LOCALE_ORDER.map(code => ({ value: code, label: LOCALE_NAMES[code] }));

  async function onChange(next) {
    setLocale(next);
    setState({ status: 'saving', error: null });
    try {
      await api.put('/users/me/preferences', { language: next });
      setState({ status: 'saved', error: null });
    } catch (err) {
      setState({ status: 'error', error: normalizeApiError(err) });
    }
  }

  return (
    <Card className="p-5 max-w-xl">
      <h2 className="text-base font-semibold text-ds-text">{t('account.preferences.title')}</h2>
      <p className="mt-1 mb-4 text-sm text-ds-text-2">{t('account.preferences.intro')}</p>
      <Select
        id="pref-language"
        label={t('account.preferences.language')}
        hint={t('account.preferences.languageHint')}
        value={locale}
        options={options}
        onChange={e => onChange(e.target.value)}
      />
      <div className="mt-4 min-h-6" aria-live="polite">
        {state.status === 'saved' && <StatusMessage tone="success">{t('account.preferences.saved')}</StatusMessage>}
        {state.status === 'error' && <StatusMessage tone="danger">{t(errorMessageKey(state.error))}</StatusMessage>}
      </div>
    </Card>
  );
}

function SecurityTab() {
  const { t } = useTranslation();
  const [form, setForm] = useState({ current: '', next: '', confirm: '' });
  const [errors, setErrors] = useState({});
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e) {
    e.preventDefault();
    const nextErrors = {};
    if (!form.current) nextErrors.current = t('account.security.required');
    const rule = validateNewPassword(form.next);
    if (rule) nextErrors.next = t(rule);
    if (form.confirm !== form.next) nextErrors.confirm = t('account.security.mismatch');
    setErrors(nextErrors);
    setResult(null);
    if (Object.keys(nextErrors).length) return;
    setBusy(true);
    try {
      await api.put('/users/me/password', { currentPassword: form.current, newPassword: form.next });
      setForm({ current: '', next: '', confirm: '' });
      setResult({ tone: 'success', text: t('account.security.changed') });
    } catch (err) {
      const n = normalizeApiError(err);
      const text = n.code === 'WRONG_PASSWORD' || n.code === 'INVALID_PASSWORD' ? t('account.security.wrongCurrent') : t(errorMessageKey(n));
      setResult({ tone: 'danger', text });
    } finally {
      setBusy(false);
    }
  }

  const set = key => e => setForm(f => ({ ...f, [key]: e.target.value }));
  return (
    <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr] items-start">
      <Card as="form" onSubmit={onSubmit} noValidate className="p-5 flex flex-col gap-4" aria-labelledby="pw-title">
        <h2 id="pw-title" className="text-base font-semibold text-ds-text">{t('account.security.passwordTitle')}</h2>
        <Input id="pw-current" type="password" autoComplete="current-password" label={t('account.security.current')} value={form.current} onChange={set('current')} error={errors.current} required />
        <Input id="pw-new" type="password" autoComplete="new-password" label={t('account.security.new')} hint={t('account.security.hint')} value={form.next} onChange={set('next')} error={errors.next} required />
        <Input id="pw-confirm" type="password" autoComplete="new-password" label={t('account.security.confirm')} value={form.confirm} onChange={set('confirm')} error={errors.confirm} required />
        <div aria-live="polite">{result && <StatusMessage tone={result.tone}>{result.text}</StatusMessage>}</div>
        <div><Button type="submit" loading={busy} icon="key">{t('account.security.submit')}</Button></div>
      </Card>
      <Card className="p-5">
        <h2 className="text-base font-semibold text-ds-text">{t('account.security.moreTitle')}</h2>
        <p className="mt-1 text-sm text-ds-text-2">{t('account.security.moreBody')}</p>
        <Button to="/settings" variant="secondary" size="sm" className="mt-4" icon="shield">{t('account.security.openSettings')}</Button>
      </Card>
    </div>
  );
}

function WalletTab({ user }) {
  const { t } = useTranslation();
  const paymentsLocked = useDemoEnvironment(s => s.server?.paymentsLocked);
  const [page, setPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const result = useAsync(`tx:${page}:${reloadKey}`, signal => (
    api.get('/users/me/transactions', { params: { page, limit: TX_PAGE_SIZE }, signal }).then(r => r.data)
  ));
  const state = { status: result.status, data: result.data ?? (result.status === 'loading' ? result.previous : undefined), error: result.error };

  const pageCount = state.data ? Math.max(1, Math.ceil((state.data.total || 0) / TX_PAGE_SIZE)) : 1;
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_1.6fr] items-start">
      <div className="flex flex-col gap-4">
        <DemoBalance user={user} />
        <StatusMessage tone="warning" title={t('account.wallet.lockedTitle')}>
          {paymentsLocked ? t('account.wallet.lockedServer') : t('account.wallet.lockedGeneric')}
        </StatusMessage>
      </div>
      <Card as="section" aria-labelledby="tx-title" className="p-5">
        <h2 id="tx-title" className="text-base font-semibold text-ds-text mb-2">{t('account.wallet.historyTitle')}</h2>
        {state.status === 'error' ? (
          <ErrorState title={t('ux.state.errorTitle')} description={t(errorMessageKey(state.error))} onRetry={() => setReloadKey(k => k + 1)} retryLabel={t('ux.action.retry')} headingLevel={3} />
        ) : state.status === 'loading' && !state.data ? (
          <TransactionListSkeleton />
        ) : state.data.transactions.length === 0 ? (
          <EmptyState icon="receipt_long" title={t('account.wallet.emptyTitle')} description={t('account.wallet.emptyBody')} headingLevel={3} />
        ) : (
          <div aria-busy={state.status === 'loading'}>
            <TransactionList transactions={state.data.transactions} />
            <Pagination
              page={page}
              pageCount={pageCount}
              onChange={setPage}
              labels={{ nav: t('ux.pagination.label'), previous: t('ux.pagination.previous'), next: t('ux.pagination.next'), page: t('ux.pagination.page') }}
            />
          </div>
        )}
      </Card>
    </div>
  );
}

export default function AccountPage() {
  const { t } = useTranslation();
  const user = useAuthStore(s => s.user);
  const setUser = useAuthStore(s => s.setUser);
  const [searchParams, setSearchParams] = useSearchParams();
  const requested = searchParams.get('tab');
  const tab = ACCOUNT_TABS.includes(requested) ? requested : 'profile';

  // Fresh copy of the account (balance included) from the authorised API.
  useEffect(() => {
    const controller = new AbortController();
    api.get('/users/me', { signal: controller.signal })
      .then(({ data }) => { if (data?.user) setUser(data.user); })
      .catch(() => { /* the store keeps the session copy; 401 is handled by the api interceptor */ });
    return () => controller.abort();
  }, [setUser]);

  const onTab = useCallback(id => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (id === 'profile') next.delete('tab'); else next.set('tab', id);
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  if (!user) return null; // ProtectedRoute guards this page
  const tabs = [
    { id: 'profile', label: t('account.tabs.profile'), icon: 'person' },
    { id: 'preferences', label: t('account.tabs.preferences'), icon: 'tune' },
    { id: 'security', label: t('account.tabs.security'), icon: 'shield' },
    { id: 'wallet', label: t('account.tabs.wallet'), icon: 'account_balance_wallet' },
    { id: 'privacy', label: t('account.tabs.privacy'), icon: 'privacy' },
  ];
  return (
    <PageContainer>
      <PageHeader
        title={t('account.title')}
        description={t('account.description')}
        eyebrow={<Badge tone="warning" icon="info" className="mb-3">{t('account.testAccount')}</Badge>}
      />
      <Tabs tabs={tabs} value={tab} onChange={onTab} label={t('account.tabs.label')} idPrefix="account" />
      <TabPanel id="profile" idPrefix="account" active={tab === 'profile'}><ProfileTab user={user} /></TabPanel>
      <TabPanel id="preferences" idPrefix="account" active={tab === 'preferences'}><PreferencesTab /></TabPanel>
      <TabPanel id="security" idPrefix="account" active={tab === 'security'}><SecurityTab /></TabPanel>
      <TabPanel id="wallet" idPrefix="account" active={tab === 'wallet'}><WalletTab user={user} /></TabPanel>
      <TabPanel id="privacy" idPrefix="account" active={tab === 'privacy'}><PrivacyControls /></TabPanel>
      <div className="mt-10">
        <ResponsibleUsePanel id="account-rg" />
      </div>
    </PageContainer>
  );
}
