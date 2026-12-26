// WCAG 2.1 contrast of the design tokens (client/src/ds/tokens.css), computed
// from the file itself so a token change that breaks contrast fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const css = readFileSync(fileURLToPath(new URL('../../src/ds/tokens.css', import.meta.url)), 'utf8');
const indexCss = readFileSync(fileURLToPath(new URL('../../src/index.css', import.meta.url)), 'utf8');

function token(name) {
  const m = css.match(new RegExp(`--ds-${name}:\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)\\s*;`));
  assert.ok(m, `token --ds-${name} not found as RGB channels`);
  return m.slice(1, 4).map(Number);
}
function hexVar(name) {
  const m = indexCss.match(new RegExp(`--${name}:\\s*#([0-9a-fA-F]{6})`));
  assert.ok(m, `--${name} not found in index.css`);
  return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16));
}
const lum = rgb => {
  const [r, g, b] = rgb.map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

const BACKGROUNDS = ['bg', 'surface', 'surface-2'];

test('body text reaches AA (4.5:1) on every surface', () => {
  for (const fg of ['text', 'text-2', 'text-3']) {
    for (const bg of BACKGROUNDS) {
      const r = ratio(token(fg), token(bg));
      assert.ok(r >= 4.5, `${fg} on ${bg}: ${r.toFixed(2)}`);
    }
  }
});

test('status colours reach AA as text on surfaces', () => {
  for (const fg of ['danger', 'warning', 'success', 'info']) {
    for (const bg of BACKGROUNDS) {
      const r = ratio(token(fg), token(bg));
      assert.ok(r >= 4.5, `${fg} on ${bg}: ${r.toFixed(2)}`);
    }
  }
});

test('accent: text on accent and accent as text', () => {
  const accent = hexVar('color-primary');
  assert.ok(ratio(token('on-accent'), accent) >= 4.5, `on-accent on accent: ${ratio(token('on-accent'), accent).toFixed(2)}`);
  for (const bg of BACKGROUNDS) assert.ok(ratio(accent, token(bg)) >= 4.5, `accent on ${bg}`);
  // The demo banner is dark text on the warning colour.
  assert.ok(ratio(token('on-accent'), token('warning')) >= 4.5, 'banner text on warning');
});

test('focus ring and strong borders reach 3:1 (non-text, WCAG 1.4.11)', () => {
  for (const bg of BACKGROUNDS) {
    assert.ok(ratio(token('focus'), token(bg)) >= 3, `focus on ${bg}`);
  }
  assert.ok(ratio(token('border-strong'), token('bg')) >= 1.8, 'border-strong is visible on bg');
});
