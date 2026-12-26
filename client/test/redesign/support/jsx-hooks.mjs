// Test-only module hooks: resolve Vite-style extensionless imports inside
// client/src and transpile .jsx with the client's own rolldown (no new deps).
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { transformSync } from 'rolldown/utils';

const SRC = fileURLToPath(new URL('../../../src/', import.meta.url));
const EXTS = ['.js', '.jsx', '/index.js', '/index.jsx'];

export async function resolve(specifier, context, next) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    const parent = fileURLToPath(context.parentURL);
    if (parent.startsWith(SRC)) {
      const base = fileURLToPath(new URL(specifier, context.parentURL));
      if (!existsSync(base) || statSync(base).isDirectory()) {
        for (const ext of EXTS) {
          if (existsSync(base + ext)) return { url: pathToFileURL(base + ext).href, shortCircuit: true };
        }
      }
    }
  }
  if (/\.(css|svg|png|webp)$/.test(specifier)) {
    return { url: 'data:text/javascript,export default ""', shortCircuit: true };
  }
  return next(specifier, context);
}

export async function load(url, context, next) {
  if (url.startsWith('file:') && url.endsWith('.jsx')) {
    const file = fileURLToPath(url);
    const src = (await readFile(file, 'utf8')).replaceAll('import.meta.env', '({ DEV: false, PROD: true, MODE: "test" })');
    const out = transformSync(file, src, { jsx: { runtime: 'automatic' } });
    if (out.errors?.length) throw new Error(`${file}: ${out.errors.map(e => e.message).join('; ')}`);
    return { format: 'module', source: out.code, shortCircuit: true };
  }
  if (url.startsWith('file:') && url.endsWith('.js') && fileURLToPath(url).startsWith(SRC)) {
    const src = await readFile(fileURLToPath(url), 'utf8');
    if (src.includes('import.meta.env')) {
      return { format: 'module', source: src.replaceAll('import.meta.env', '({ DEV: false, PROD: true, MODE: "test" })'), shortCircuit: true };
    }
  }
  return next(url, context);
}
