import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from '../../i18n';
import { getConsent, setConsent } from '../../services/consent.js';
import { Card, Button, Icon, StatusMessage } from '../../ds';

function ConsentRow({ id, label, description, checked, disabled, onChange }) {
  return (
    <div className="flex items-start gap-3 py-3">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={e => onChange(e.target.checked)}
        className="mt-0.5 w-5 h-5 accent-[var(--ds-accent)] disabled:opacity-60"
        aria-describedby={`${id}-desc`}
      />
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-semibold text-ds-text">{label}</label>
        <p id={`${id}-desc`} className="text-sm text-ds-text-2">{description}</p>
      </div>
    </div>
  );
}

/**
 * Cookie preferences (existing local consent store, services/consent.js),
 * links to the legal texts and to the legacy settings page that holds the
 * account-deletion flow. Data export is not offered here: the server route
 * is registered as GET with a JSON body (see docs/AUDIT.md, finding F-07).
 */
export default function PrivacyControls() {
  const { t } = useTranslation();
  const initial = getConsent() || { analytics: false, marketing: false };
  const [prefs, setPrefs] = useState({ analytics: !!initial.analytics, marketing: !!initial.marketing });
  const [saved, setSaved] = useState(false);

  function save() {
    setConsent(prefs);
    setSaved(true);
  }

  return (
    <div className="flex flex-col gap-6">
      <Card as="section" aria-labelledby="privacy-cookies" className="p-5">
        <h2 id="privacy-cookies" className="text-base font-semibold text-ds-text">{t('privacy.cookies.title')}</h2>
        <p className="mt-1 text-sm text-ds-text-2">{t('privacy.cookies.intro')}</p>
        <div className="mt-3 divide-y divide-ds-border">
          <ConsentRow id="consent-necessary" label={t('privacy.cookies.necessary')} description={t('privacy.cookies.necessaryDesc')} checked disabled onChange={() => {}} />
          <ConsentRow id="consent-analytics" label={t('privacy.cookies.analytics')} description={t('privacy.cookies.analyticsDesc')} checked={prefs.analytics} onChange={v => { setSaved(false); setPrefs(p => ({ ...p, analytics: v })); }} />
          <ConsentRow id="consent-marketing" label={t('privacy.cookies.marketing')} description={t('privacy.cookies.marketingDesc')} checked={prefs.marketing} onChange={v => { setSaved(false); setPrefs(p => ({ ...p, marketing: v })); }} />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button onClick={save} icon="save">{t('privacy.cookies.save')}</Button>
          {saved && <span role="status" className="inline-flex items-center gap-1 text-sm text-ds-success"><Icon name="check_circle" size={18} />{t('privacy.cookies.saved')}</span>}
        </div>
      </Card>

      <Card as="section" aria-labelledby="privacy-data" className="p-5">
        <h2 id="privacy-data" className="text-base font-semibold text-ds-text">{t('privacy.data.title')}</h2>
        <p className="mt-1 text-sm text-ds-text-2">{t('privacy.data.intro')}</p>
        <StatusMessage tone="neutral" className="mt-4">{t('privacy.data.exportUnavailable')}</StatusMessage>
        <ul className="mt-4 flex flex-col gap-2 text-sm">
          <li><Link to="/legal/privacy" className="text-ds-accent hover:underline underline-offset-4">{t('shell.footer.privacy')}</Link></li>
          <li><Link to="/legal/cookies" className="text-ds-accent hover:underline underline-offset-4">{t('shell.footer.cookies')}</Link></li>
          <li><Link to="/settings" className="text-ds-text-2 hover:text-ds-text hover:underline underline-offset-4">{t('privacy.data.deletion')}</Link></li>
        </ul>
      </Card>
    </div>
  );
}
