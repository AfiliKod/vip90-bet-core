import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePlayerUi } from '../../src/playerUi.js';

test('player UI defaults to classic', () => {
  for (const v of [undefined, null, '', 'classic', 'new', 'true', '1']) {
    assert.equal(resolvePlayerUi(v), 'classic', String(v));
  }
});

test('player UI is redesign only when asked for', () => {
  for (const v of ['redesign', ' Redesign ', 'REDESIGN']) assert.equal(resolvePlayerUi(v), 'redesign', v);
});
