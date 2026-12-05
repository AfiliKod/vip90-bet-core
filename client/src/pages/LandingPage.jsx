/**
 * Landing page (`/`): sports and casino in one feed.
 *
 * The casino page moved to `/casino` only (HomePage.jsx). Here the rows
 * alternate between the two: live matches, popular casino games, upcoming
 * matches, tournaments, our own games, new games. Section order and visibility come from
 * the admin "Pages" setting (see home/landingSections.js); rows whose module
 * is off, or that have nothing to show, are not rendered.
 */
import { Fragment, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from '../i18n';
import api from '../services/api';
import BetSlip, { SlipContent } from '../components/BetSlip';
import MiniEventCard from '../components/MiniEventCard';
import RecentWinnersTicker from '../components/RecentWinnersTicker';
import HomeSidebar from '../components/home/HomeSidebar';
import WinnersPanel from '../components/home/WinnersPanel';
import PromoPanel from '../components/home/PromoPanel';
import PromoHeroSlider from '../components/home/PromoHeroSlider';
import HomePromoCards from '../components/home/HomePromoCards';
import TournamentCard from '../components/tournaments/TournamentCard';
import { pickHomeTournaments } from '../utils/tournaments';
import { PROMO_CARD_SLOTS } from './home/promoCards';
import { useAuthStore } from '../store/authStore';
import { useBrandingStore } from '../store/brandingStore';
import { useEventsStore } from '../store/eventsStore';
import { useGameActivityStore } from '../store/gameActivityStore';
import { useModuleStore } from '../store/moduleStore';
import { hasDisplayableOdds } from '../utils/oddsUtils';
import { GameRowSection, IgamesGameCard, InhouseGameCard } from './home/homeRows';
import { getInhouseGames, useIgamesCatalog } from './home/homeCatalog';
import { resolveLandingSections, pickEventsWithOdds } from './home/landingSections';
import { HOME_CARD, HOME_BORDER } from './home/homeTheme';

const MATCHES_PER_ROW = 8;
// Upcoming events come sorted by start time and many have no odds yet:
// `hasOdds=1` makes the server skip those, and a few spare rows cover events
// whose markets exist but carry no price yet (hasDisplayableOdds).
const UPCOMING_FETCH_LIMIT = 24;
const TOURNAMENT_CARDS = 3;

// Placeholders with the real cards' size: rows whose data is still loading
// keep their height, so later rows do not jump down when it arrives (CLS).
function MatchSkeleton() {
  return <div className="shrink-0 w-[260px] sm:w-[280px] h-[118px] rounded-xl animate-pulse" style={{ background: HOME_CARD, border: `1px solid ${HOME_BORDER}` }} />;
}
function GameSkeleton() {
  return <div className="shrink-0 w-[140px] sm:w-[150px] aspect-[3/4] rounded-xl animate-pulse" style={{ background: HOME_CARD, border: `1px solid ${HOME_BORDER}` }} />;
}
function TournamentSkeleton() {
  return <div className="shrink-0 w-[280px] sm:w-[300px] lg:w-[calc((100%-2rem)/3)] h-[400px] rounded-2xl animate-pulse" style={{ background: HOME_CARD, border: `1px solid ${HOME_BORDER}` }} />;
}
const SKELETON_COUNT = 6;
const skeletons = Comp => Array.from({ length: SKELETON_COUNT }, (_, i) => <Comp key={i} />);

function MatchCard({ event, live }) {
  return (
    <div className="shrink-0 w-[260px] sm:w-[280px]">
      <MiniEventCard event={event} live={live} />
    </div>
  );
}

export default function LandingPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const siteName = useBrandingStore(s => s.siteName) || '';
  const currentUser = useAuthStore(s => s.user);
  const bettingOn = useModuleStore(s => s.available.betting !== false);
  const casinoOn = useModuleStore(s => s.available['casino-content'] !== false);

  const [pageContent, setPageContent] = useState(null);
  const [upcoming, setUpcoming] = useState(null); // null = loading
  const [liveLoaded, setLiveLoaded] = useState(false);
  const [tournaments, setTournaments] = useState(null); // null = loading
  const { events, fetchEvents, initSocket, cleanup } = useEventsStore();
  const { popularGames, newGames, loaded: casinoLoaded } = useIgamesCatalog({ enabled: casinoOn });

  useEffect(() => {
    api.get('/pages/home').then(({ data }) => setPageContent(data?.content || null)).catch(() => {});
  }, []);

  useEffect(() => {
    if (currentUser) useGameActivityStore.getState().ensureLoaded();
  }, [currentUser]);

  // Live rows use the shared events store so the socket keeps their odds fresh.
  useEffect(() => {
    if (!bettingOn) return undefined;
    initSocket();
    fetchEvents('all', 'live').finally(() => setLiveLoaded(true));
    return cleanup;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bettingOn]);

  useEffect(() => {
    if (!bettingOn) return undefined;
    let cancelled = false;
    api.get(`/events?status=upcoming&hasOdds=1&limit=${UPCOMING_FETCH_LIMIT}`)
      .then(({ data }) => { if (!cancelled) setUpcoming(data?.events || []); })
      .catch(() => { if (!cancelled) setUpcoming([]); });
    return () => { cancelled = true; };
  }, [bettingOn]);

  // Running tournaments first, then upcoming ones; the row hides when there are none.
  useEffect(() => {
    let cancelled = false;
    const phase = p => api.get('/tournaments', { params: { phase: p } }).then(({ data }) => data?.items || []).catch(() => []);
    Promise.all([phase('running'), phase('upcoming')])
      .then(([running, upcoming]) => { if (!cancelled) setTournaments(pickHomeTournaments(running, upcoming, TOURNAMENT_CARDS)); });
    return () => { cancelled = true; };
  }, []);

  const order = resolveLandingSections(pageContent?.sectionOrder, { betting: bettingOn, casino: casinoOn }, pageContent?.hiddenSections);
  const liveEvents = pickEventsWithOdds(events.filter(e => e.status === 'live'), hasDisplayableOdds, MATCHES_PER_ROW);
  const upcomingEvents = pickEventsWithOdds(upcoming || [], hasDisplayableOdds, MATCHES_PER_ROW);
  const inhouseGames = getInhouseGames(t);

  const SECTIONS = {
    hero: <PromoHeroSlider />,

    liveBets: liveEvents.length > 0 || !liveLoaded ? (
      <GameRowSection id="canli-maclar" icon="sensors" title={t('home.landing.liveNow')} subtitle={t('home.landing.liveNowDesc')} viewAllTo="/live-betting" viewAllLabel={t('home.landing.goLive')}>
        {liveEvents.length > 0 ? liveEvents.map(ev => <MatchCard key={ev._id} event={ev} live />) : skeletons(MatchSkeleton)}
      </GameRowSection>
    ) : null,

    casinoGames: popularGames.length > 0 || !casinoLoaded ? (
      <>
        <GameRowSection id="populer-casino" icon="whatshot" title={t('home.landing.popularCasino')} viewAllTo="/casino" viewAllLabel={t('home.landing.toCasino')}>
          {popularGames.length > 0 ? popularGames.map(g => <IgamesGameCard key={g.game_code} game={g} />) : skeletons(GameSkeleton)}
        </GameRowSection>
        <HomePromoCards slot={PROMO_CARD_SLOTS.AFTER_POPULAR_CASINO} />
      </>
    ) : null,

    sportsBets: upcomingEvents.length > 0 || upcoming === null ? (
      <GameRowSection id="one-cikan-maclar" icon="sports_soccer" title={t('home.landing.featuredMatches')} subtitle={t('home.landing.featuredMatchesDesc')} viewAllTo="/sports-betting" viewAllLabel={t('home.landing.allMatches')}>
        {upcomingEvents.length > 0 ? upcomingEvents.map(ev => <MatchCard key={ev._id} event={ev} />) : skeletons(MatchSkeleton)}
      </GameRowSection>
    ) : null,

    tournaments: tournaments === null || tournaments.length > 0 ? (
      <GameRowSection id="turnuvalar" icon="emoji_events" title={t('home.landing.tournaments')} subtitle={t('home.landing.tournamentsDesc')} viewAllTo="/tournaments" viewAllLabel={t('home.landing.allTournaments')}>
        {tournaments
          ? tournaments.map(item => <div key={item.id} className="shrink-0 w-[280px] sm:w-[300px] lg:w-[calc((100%-2rem)/3)] grid"><TournamentCard item={item} /></div>)
          : Array.from({ length: TOURNAMENT_CARDS }, (_, i) => <TournamentSkeleton key={i} />)}
      </GameRowSection>
    ) : null,

    inhouseGames: (
      <GameRowSection id="ozel-oyunlar" icon="diamond" title={t('home.games.exclusive')} subtitle={t('home.games.exclusiveDesc', { siteName })}>
        {inhouseGames.map(g => <InhouseGameCard key={g.path} game={g} />)}
      </GameRowSection>
    ),
  };

  // New provider games close the feed; they follow the casinoGames switch.
  const showNewGames = order.includes('casinoGames') && newGames.length > 0;

  // Left menu: jump to the rows this page actually shows (the casino page's
  // default categories point at rows that only exist on /casino), then the
  // two full pages.
  const ROW_LINKS = {
    liveBets: { icon: 'sensors', label: t('home.landing.liveNow'), target: 'canli-maclar' },
    casinoGames: { icon: 'whatshot', label: t('home.landing.popularCasino'), target: 'populer-casino' },
    sportsBets: { icon: 'sports_soccer', label: t('home.landing.featuredMatches'), target: 'one-cikan-maclar' },
    tournaments: { icon: 'emoji_events', label: t('home.landing.tournaments'), target: 'turnuvalar' },
    inhouseGames: { icon: 'diamond', label: t('home.games.exclusive'), target: 'ozel-oyunlar' },
  };
  const scrollTo = id => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const categories = [
    ...order.filter(id => ROW_LINKS[id] && SECTIONS[id]).map(id => ({ key: id, icon: ROW_LINKS[id].icon, label: ROW_LINKS[id].label, onClick: () => scrollTo(ROW_LINKS[id].target) })),
    ...(showNewGames ? [{ key: 'newGames', icon: 'fiber_new', label: t('home.sidebar.newGames'), onClick: () => scrollTo('yeni-oyunlar') }] : []),
    ...(bettingOn ? [{ key: 'sports', icon: 'sports', label: t('nav.sports'), onClick: () => navigate('/sports-betting') }] : []),
    ...(casinoOn ? [{ key: 'casino', icon: 'casino', label: t('nav.casino'), onClick: () => navigate('/casino') }] : []),
  ];

  return (
    <div className="min-h-full lg:flex lg:gap-5 lg:px-5 lg:pt-5 lg:items-stretch">
      <HomeSidebar categories={categories} />
      <div className="flex-1 min-w-0 flex flex-col">
        <RecentWinnersTicker />
        <div className="lg:grid lg:grid-cols-[1fr_260px] lg:gap-4 lg:items-start">
          <div className="min-w-0 pb-6">
            {order.map(id => (SECTIONS[id] ? <Fragment key={id}>{SECTIONS[id]}</Fragment> : null))}
            {showNewGames && (
              <GameRowSection id="yeni-oyunlar" icon="fiber_new" title={t('home.sidebar.newGames')} viewAllTo="/casino" viewAllLabel={t('home.games.viewAll')}>
                {newGames.map(g => <IgamesGameCard key={g.game_code} game={g} />)}
              </GameRowSection>
            )}
            <HomePromoCards slot={PROMO_CARD_SLOTS.END} />
          </div>

          <div className="hidden lg:flex lg:flex-col lg:gap-4">
            {/* The landing page has odds on it, so the slip always has a place in the right rail. */}
            {bettingOn && (
              <div className="rounded-xl overflow-hidden" style={{ background: HOME_CARD, border: `1px solid ${HOME_BORDER}` }}>
                <SlipContent />
              </div>
            )}
            <WinnersPanel />
            <PromoPanel />
          </div>
        </div>
        {bettingOn && <BetSlip desktopHidden />}
      </div>
    </div>
  );
}
