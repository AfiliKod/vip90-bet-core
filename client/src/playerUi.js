// Player interface selection, fixed at build time.
//
// 'classic' (default): the player interface as it was before the redesign
// (Navbar/BottomNav, HomeSidebar, LandingPage at `/`, 110 % root size).
// 'redesign': the redesigned shell and pages (shell/, pages/redesign/, ds/);
// opt in with VITE_PLAYER_UI=redesign when building the client.
// main.jsx copies the value to <html data-player-ui>, which scopes the
// redesign's global CSS (index.css, ds/tokens.css).
export function resolvePlayerUi(value) {
  return String(value ?? '').trim().toLowerCase() === 'redesign' ? 'redesign' : 'classic';
}

export const PLAYER_UI = resolvePlayerUi(import.meta.env?.VITE_PLAYER_UI);
export const isRedesign = PLAYER_UI === 'redesign';
