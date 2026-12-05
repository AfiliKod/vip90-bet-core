import { useEffect, useState } from 'react';
import api from '../services/api';
import { useTranslation } from '../i18n';
import { PHASES } from '../utils/tournaments.js';
import TournamentCard from '../components/tournaments/TournamentCard.jsx';

/**
 * Tournaments lobby: running / upcoming / finished. The pools grow with every
 * entry, so the list refreshes every 15 s (spec: 2026-12-05-tournaments-design.md).
 */
export default function Tournaments() {
  const { t } = useTranslation();
  const [phase, setPhase] = useState('running');
  const [items, setItems] = useState(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = () => api.get('/tournaments', { params: { phase } })
      .then((r) => { if (!cancelled) { setItems(r.data.items); setError(false); } })
      .catch(() => { if (!cancelled) setError(true); });
    load();
    const id = setInterval(load, 15000);
    return () => { cancelled = true; clearInterval(id); };
  }, [phase]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <header className="relative mb-6 overflow-hidden rounded-2xl border border-white/10 p-6 sm:p-8"
        style={{ background: 'radial-gradient(120% 140% at 0% 0%, rgba(217,119,6,.35), transparent 55%), radial-gradient(120% 140% at 100% 100%, rgba(124,58,237,.35), transparent 55%), var(--color-bg-card, #151a23)' }}>
        <span className="material-symbols-outlined pointer-events-none absolute right-4 top-2 !text-[120px] text-white/5" aria-hidden="true">emoji_events</span>
        <h1 className="text-2xl font-black text-text-1 sm:text-3xl">🏆 {t('tournaments.title')}</h1>
        <p className="mt-2 max-w-2xl text-sm text-text-2 sm:text-base">{t('tournaments.subtitle')}</p>
        <div className="mt-4 flex flex-wrap gap-2 text-xs text-text-2">
          {['step1', 'step2', 'step3'].map((k, i) => (
            <span key={k} className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/20 px-3 py-1">
              <span className="grid h-4 w-4 place-items-center rounded-full bg-primary text-[10px] font-black text-bg-deep">{i + 1}</span>
              {t(`tournaments.how.${k}`)}
            </span>
          ))}
        </div>
      </header>

      <div role="tablist" className="mb-5 flex gap-1 rounded-xl border border-white/10 bg-bg-card p-1">
        {PHASES.map((p) => (
          <button key={p} role="tab" aria-selected={phase === p} onClick={() => { if (p !== phase) { setItems(null); setPhase(p); } }}
            className={`flex-1 rounded-lg px-3 py-2 text-sm font-bold transition ${phase === p ? 'bg-gradient-to-r from-primary to-accent text-bg-deep' : 'text-text-3 hover:text-text-1'}`}>
            {t(`tournaments.tab.${p}`)}
          </button>
        ))}
      </div>

      {error && <div className="mb-4 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">{t('tournaments.loadError')}</div>}

      {items === null && !error ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => <div key={i} className="h-80 animate-pulse rounded-2xl bg-bg-card" />)}
        </div>
      ) : items?.length ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((it) => <TournamentCard key={it.id} item={it} />)}
        </div>
      ) : !error && (
        <div className="rounded-2xl border border-white/10 bg-bg-card py-16 text-center text-text-3">
          <div className="text-4xl">🏆</div>
          <div className="mt-2 text-sm">{t(`tournaments.empty.${phase}`)}</div>
        </div>
      )}
    </div>
  );
}
