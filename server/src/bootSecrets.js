/**
 * Imported by `server.js` right after `dotenv/config`, before any other module: the CORE secrets policy
 * runs first and a refused start exits before the server listens (`config/secretBoot.js`).
 */
import { bootSecrets } from './config/secretBoot.js';

try {
  await bootSecrets(process.env);
} catch (e) {
  console.error(`[secrets] ${e?.message || e}`);
  process.exit(1);
}
