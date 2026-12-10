// Loaded by scripts/platform-bootstrap.mjs as its FIRST import. ES module imports are evaluated before the
// importing file's body, so a dotenv call in the script body ran after the models it imports had been compiled:
// they read TENANCY_MODE at module load and saw it unset (single mode). In multi mode that compiled User with its
// global identity uniques, and Mongoose autoIndex rebuilt the indexes migration 0010 drops.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const requireFromServer = createRequire(join(ROOT, 'server', 'package.json'));
const dotenv = requireFromServer('dotenv');

// Unchanged order: the root .env first, then server/.env; values already in the environment win.
dotenv.config({ path: join(ROOT, '.env'), quiet: true });
dotenv.config({ path: join(ROOT, 'server', '.env'), quiet: true });
