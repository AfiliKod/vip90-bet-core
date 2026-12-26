import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import HomeSidebar from './home/HomeSidebar';
import Footer from './Footer';
import LiveHelp from './LiveHelp';
import ShellFooter from '../shell/Footer.jsx';
import ChatWidgetContainer from './chat/ChatWidgetContainer';
import CookieConsent from './CookieConsent';
import ScrollToTop from './ScrollToTop';
import { isRedesign } from '../playerUi.js';

/** Player route wrapper: the classic layout, or the redesign's (playerUi.js). */
export default function Layout(props) {
  return isRedesign ? <ShellLayout {...props} /> : <ClassicLayout {...props} />;
}

function ClassicLayout({ children, noSidebar = false }) {
  const { pathname } = useLocation();
  // Canlı Yardım'ın sabit sağ-alt İKONU kaldırıldı (kullanıcı isteği) ama
  // özelliğin kendisi durmuyor — Footer'daki "Canlı Yardım" linki hâlâ
  // onOpenHelp ile bu paneli açabiliyor.
  const [helpOpen, setHelpOpen] = useState(false);
  // Bahis/Live/EventDetail kendi bağlam-duyarlı HomeSidebar'ını içeride
  // kendisi render ediyor; Casino ve Anasayfa da kendi yerleşimini yönetiyor.
  // /legal/* kendi TOC (içindekiler) sidebar'ını (LegalLayout) korur — iki
  // sidebar üst üste binmesin diye burada HomeSidebar verilmiyor.
  // Kampanyalar/Hakkımızda/Kariyer/Basın/İletişim/Yardım Masası/Profil/
  // Bahislerim/Ayarlar kullanıcı isteğiyle sadeleştirildi: sol sidebar +
  // sağ ray yok, yalnızca üst menü + tek sütun içerik + footer.
  // Favoriler/Son Oynananlar bu sadeleştirmenin dışında, HomeSidebar'ı
  // korumaya devam ediyor. `noSidebar` yalnız 404 sayfası için: eşleşmeyen
  // yolda sidebar'ın veri çekmesine gerek yok.
  const SIMPLE_PATHS = ['/promotions', '/tournaments', '/help', '/profile', '/my-bets', '/settings', '/about', '/career', '/press', '/contact'];
  const showSidebar = !noSidebar && !pathname.startsWith('/casino') && !pathname.startsWith('/events/') && !pathname.startsWith('/tournaments/') && !pathname.startsWith('/legal') && pathname !== '/' && pathname !== '/sports-betting' && pathname !== '/live-betting' && !SIMPLE_PATHS.includes(pathname);

  return (
    <div className="pb-14 lg:pb-0 relative" style={{ height: 'calc(100vh - 56px)' }}>
      {/* Sidebar + içerik TEK scroll konteynerinde birlikte akar — Footer bu
          konteynerin içinde ama flex satırının DIŞINDA, tam genişlikte durur.
          Eskiden Footer flex-1 (içerik) sütununun içindeydi: sidebar içerik
          sütunundan kısa kaldığında Footer yalnızca içerik sütunu genişliğinde
          görünüyor, solunda sidebar'ın altında boşluk kalıyordu. */}
      <div className="h-full overflow-y-auto relative" data-scroll-container>
        <div className="flex">
          {showSidebar && (
            <div className="hidden lg:block shrink-0 pl-5 pt-5">
              <HomeSidebar />
            </div>
          )}
          <div className="flex-1 min-w-0">
            {children}
          </div>
        </div>
        <Footer onOpenHelp={() => setHelpOpen(true)} />
      </div>

      <LiveHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
      <ChatWidgetContainer />
      <ScrollToTop hidden={helpOpen} />
      <CookieConsent />
    </div>
  );
}

/**
 * Content wrapper for player routes inside the redesigned shell
 * (shell/AppShell.jsx, VITE_PLAYER_UI=redesign). The shell owns navigation; this adds the footer and
 * keeps the site-wide widgets that predate the redesign: the cookie consent
 * banner (privacy) and the support chat launcher.
 *
 * The page now scrolls with the window (the old fixed-height scroll container
 * and its HomeSidebar, ScrollToTop and LiveHelp are gone: the side navigation
 * replaces the sidebar and the help centre replaces the footer help panel).
 * `noSidebar` is accepted for compatibility with existing routes.
 */
// eslint-disable-next-line no-unused-vars
function ShellLayout({ children, noSidebar = false }) {
  return (
    <>
      <div className="min-w-0">{children}</div>
      <ShellFooter />
      <ChatWidgetContainer />
      <CookieConsent />
    </>
  );
}
