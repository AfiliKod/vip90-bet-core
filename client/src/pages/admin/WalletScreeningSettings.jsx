import { useCallback, useEffect, useState } from 'react';
import api from '../../services/api';
import { useTranslation } from '../../i18n';
import {
  tronStatus, tronRuleOptions, operatorTronRule, operatorPolicyWithTron, screeningErrorMessage,
} from './walletScreeningLogic.js';

const card = 'rounded-xl border border-white/10 bg-bg-card p-4';
const MODE_TONE = {
  off: 'bg-white/10 text-text-2',
  report: 'bg-warning/15 text-warning',
  enforce: 'bg-success/15 text-success',
};

/**
 * Compliance → Wallet screening: the operator's screening provider status and the TRON (TRC20) rule.
 *
 * Reads `GET /api/admin/compliance/screening` (provider, misconfiguration, warnings, `status.tron`) and
 * `GET /api/admin/compliance/policy` (the operator level's stated rule). The TRON rule (`walletScreening.tron`:
 * monitor | enforce) is written to the operator policy (`PUT /api/admin/compliance/policy`); `enforce` is offered
 * only when the provider can screen TRON, and a refusal by the API is shown with its own message.
 */
export default function WalletScreeningSettings() {
  const { t } = useTranslation();
  const [view, setView] = useState(null); // screening settings answer
  const [policy, setPolicy] = useState(null); // policy answer
  const [choice, setChoice] = useState('monitor');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => Promise.all([
    api.get('/admin/compliance/screening'),
    api.get('/admin/compliance/policy'),
  ]).then(([screening, pol]) => {
    setView(screening.data);
    setPolicy(pol.data);
    setChoice(operatorTronRule(pol.data?.operator?.current) ?? tronStatus(screening.data?.status).rule);
    setError('');
  }).catch((e) => setError(screeningErrorMessage(e, t))), [t]);

  useEffect(() => { load(); }, [load]);

  const status = view?.status || null;
  const tron = tronStatus(status);
  const options = tronRuleOptions(tron);
  const stated = operatorTronRule(policy?.operator?.current);
  const enforceBlocked = choice === 'enforce' && !tron.capable;
  const unchanged = stated === choice;

  async function save() {
    if (enforceBlocked) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await api.put('/admin/compliance/policy', operatorPolicyWithTron(policy?.operator?.current ?? null, choice));
      setNotice(t('admin.walletScreening.ok.saved'));
      await load();
    } catch (e) {
      setError(screeningErrorMessage(e, t));
    } finally {
      setBusy(false);
    }
  }

  if (!view && !error) {
    return <div className={`${card} text-center text-sm text-text-3`}>{t('common.loading')}</div>;
  }

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      {error && <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">{error}</div>}
      {notice && <div className="rounded-lg border border-success/30 bg-success/10 p-3 text-sm text-success">{notice}</div>}

      {status && (
        <section className={card} aria-labelledby="ws-provider">
          <h3 id="ws-provider" className="text-sm font-extrabold text-text-1">{t('admin.walletScreening.providerTitle')}</h3>
          <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-text-3">{t('admin.walletScreening.provider')}</dt>
            <dd className="font-mono text-text-1">{status.provider || t('admin.walletScreening.providerNone')}</dd>
            <dt className="text-text-3">{t('admin.walletScreening.mode')}</dt>
            <dd>
              <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${MODE_TONE[tron.mode] || MODE_TONE.off}`}>
                {t(`admin.walletScreening.modeValue.${MODE_TONE[tron.mode] ? tron.mode : 'off'}`)}
              </span>
            </dd>
          </dl>
          {status.misconfigured && (
            <p className="mt-3 rounded-lg border border-danger/30 bg-danger/10 p-2 text-xs text-danger">
              {t('admin.walletScreening.misconfigured')} {status.misconfigured}
            </p>
          )}
          <p className="mt-3 text-xs text-text-3">{t('admin.walletScreening.providerHint')}</p>
        </section>
      )}

      <section className={card} aria-labelledby="ws-tron">
        <h3 id="ws-tron" className="text-sm font-extrabold text-text-1">{t('admin.walletScreening.tronTitle')}</h3>
        <p className="mt-1 text-xs text-text-3">{t('admin.walletScreening.tronIntro')}</p>

        <div className={`mt-3 flex items-start gap-2 rounded-lg border p-3 text-sm ${tron.capable ? 'border-success/30 bg-success/10 text-success' : 'border-warning/30 bg-warning/10 text-warning'}`}>
          <span className="material-symbols-outlined !text-[18px]" aria-hidden="true">{tron.capable ? 'verified' : 'warning'}</span>
          <div>
            <div className="font-bold">{t(tron.capable ? 'admin.walletScreening.capable' : 'admin.walletScreening.notCapable')}</div>
            {!tron.capable && tron.reason && <div className="mt-0.5 text-xs">{tron.reason}</div>}
          </div>
        </div>

        <dl className="mt-3 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-text-3">{t('admin.walletScreening.effectiveRule')}</dt>
          <dd className="text-text-1">
            {t(`admin.walletScreening.rule.${tron.rule}`)}
            <span className="ml-2 text-xs text-text-3">({t(`admin.walletScreening.source.${['policy', 'legacy', 'default'].includes(tron.source) ? tron.source : 'default'}`)})</span>
          </dd>
        </dl>

        {tron.warning && (
          <p className="mt-3 rounded-lg border border-warning/30 bg-warning/10 p-2 text-xs text-warning">{tron.warning}</p>
        )}

        <fieldset className="mt-4" disabled={busy}>
          <legend className="text-xs font-bold uppercase tracking-wide text-text-3">{t('admin.walletScreening.operatorRule')}</legend>
          <div className="mt-2 flex flex-col gap-2">
            {options.map((o) => (
              <label key={o.value} className={`flex items-start gap-2 rounded-lg border border-white/10 p-3 text-sm ${o.disabled ? 'opacity-60' : 'cursor-pointer hover:bg-white/5'}`}>
                <input
                  type="radio" name="tron-rule" value={o.value}
                  checked={choice === o.value}
                  disabled={o.disabled}
                  onChange={() => setChoice(o.value)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-bold text-text-1">{t(`admin.walletScreening.rule.${o.value}`)}</span>
                  <span className="mt-0.5 block text-xs text-text-3">{t(`admin.walletScreening.ruleHint.${o.value}`)}</span>
                  {o.disabled && <span className="mt-0.5 block text-xs text-warning">{t('admin.walletScreening.enforceUnavailable')}</span>}
                </span>
              </label>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-3">
            <button
              type="button" onClick={save} disabled={busy || enforceBlocked || unchanged}
              className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white transition hover:bg-primary/90 disabled:opacity-50"
            >
              {t('admin.walletScreening.save')}
            </button>
            {stated === null && <span className="text-xs text-text-3">{t('admin.walletScreening.notStated')}</span>}
          </div>
        </fieldset>
        <p className="mt-4 text-xs text-text-3">{t('admin.walletScreening.vendorConfirm')}</p>
      </section>
    </div>
  );
}
