import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { toastMessage } from './toastMessage.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('toastMessage: a string stays as it is', () => {
  assert.equal(toastMessage('saved'), 'saved');
});

test('toastMessage: an API error object shows its message, then its code', () => {
  assert.equal(toastMessage({ code: 'CUSTODIAL_DISABLED', message: 'closed' }), 'closed');
  assert.equal(toastMessage({ code: 'CUSTODIAL_DISABLED' }), 'CUSTODIAL_DISABLED');
  assert.equal(toastMessage({ message: '' , code: 'X' }), 'X');
});

test('toastMessage: null/undefined are empty, primitives are stringified, other objects become text', () => {
  assert.equal(toastMessage(null), '');
  assert.equal(toastMessage(undefined), '');
  assert.equal(toastMessage(410), '410');
  assert.equal(toastMessage(true), 'true');
  assert.equal(typeof toastMessage({ a: 1 }), 'string');
});

test('the toast store and ToastSystem normalise the message instead of rendering an object', () => {
  const store = readFileSync(path.join(ROOT, 'src/store/toastStore.js'), 'utf8');
  const system = readFileSync(path.join(ROOT, 'src/components/ToastSystem.jsx'), 'utf8');
  assert.match(store, /import \{ toastMessage \} from '\.\.\/utils\/toastMessage\.js';/);
  assert.match(store, /msg: toastMessage\(msg\)/);
  assert.match(system, /<span>\{toastMessage\(t\.msg\)\}<\/span>/);
});