import { extensions } from './extensions/index.js';
import ReactDOM from 'react-dom/client';
import App from './App';
import { PLAYER_UI } from './playerUi.js';
import { I18nProvider } from './i18n/I18nProvider.jsx';
import { preloadInitialLocale } from './i18n/index.js';
import './index.css';
import './utils/scrollbar.js';

// Scopes the redesign's global CSS (playerUi.js); set before the first render.
document.documentElement.dataset.playerUi = PLAYER_UI;

// yalnızca geliştirme: ?rrweb=1 ile oturum kaydı (landing oynatması için)
if (import.meta.env.DEV) import('./dev/rrwebRecorder.js');

// A returning visitor's language (one small chunk) loads before the first
// render; Turkish needs no wait. A failed load falls back to Turkish.
preloadInitialLocale().finally(() => {
  ReactDOM.createRoot(document.getElementById('root')).render(
    <I18nProvider>
      {extensions.wrapApp(<App />)}
    </I18nProvider>
  );
});
