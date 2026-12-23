import Footer from '../shell/Footer.jsx';
import ChatWidgetContainer from './chat/ChatWidgetContainer';
import CookieConsent from './CookieConsent';

/**
 * Content wrapper for player routes inside the redesigned shell
 * (shell/AppShell.jsx). The shell owns navigation; this adds the footer and
 * keeps the site-wide widgets that predate the redesign: the cookie consent
 * banner (privacy) and the support chat launcher.
 *
 * The page now scrolls with the window (the old fixed-height scroll container
 * and its HomeSidebar, ScrollToTop and LiveHelp are gone: the side navigation
 * replaces the sidebar and the help centre replaces the footer help panel).
 * `noSidebar` is accepted for compatibility with existing routes.
 */
// eslint-disable-next-line no-unused-vars
export default function Layout({ children, noSidebar = false }) {
  return (
    <>
      <div className="min-w-0">{children}</div>
      <Footer />
      <ChatWidgetContainer />
      <CookieConsent />
    </>
  );
}
