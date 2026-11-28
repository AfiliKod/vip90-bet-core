/**
 * Resolves `server/` dependencies (`mongoose`, `bcryptjs`) from scripts outside `server/`
 * without adding duplicate packages to the root `package.json`.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const requireFromServer = createRequire(path.join(REPO_ROOT, 'server', 'package.json'));

export const mongoose = requireFromServer('mongoose');
export const bcrypt = requireFromServer('bcryptjs');
