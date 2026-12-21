import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionBlockReason, closeOutcome, closeReturnedMoney } from './igamesSessionBlock.js';

test('a session held for review is not retried; anything else is', () => {
  assert.equal(sessionBlockReason({ code: 'SESSION_ACTIVE', reason: 'review' }), 'review');
  assert.equal(sessionBlockReason({ code: 'SESSION_ACTIVE', reason: 'in_progress' }), 'busy');
  assert.equal(sessionBlockReason({ code: 'SESSION_ACTIVE', reason: 'provider' }), 'busy');
  // An older server without `reason`.
  assert.equal(sessionBlockReason({ code: 'SESSION_ACTIVE' }), 'busy');
  assert.equal(sessionBlockReason(undefined), 'busy');
});

test('close outcome', () => {
  assert.equal(closeOutcome(null), 'closed');
  assert.equal(closeOutcome({ response: { data: { error: { code: 'IGAMES_SESSION_NEEDS_RECONCILIATION' } } } }), 'review');
  assert.equal(closeOutcome({ response: { data: { error: { code: 'IGAMES_CLOSE_IN_PROGRESS' } } } }), 'busy');
  assert.equal(closeOutcome({ message: 'Network Error' }), 'busy');
});

test('a close returned money only when it withdrew or credited something', () => {
  assert.equal(closeReturnedMoney({ closed: true, withdrawnAmount: 0, message: 'Aktif oturum yok' }), false);
  assert.equal(closeReturnedMoney({ closed: true, withdrawnAmount: 12.5, finalBalance: 12.5 }), true);
  assert.equal(closeReturnedMoney({ closed: true, withdrawnAmount: 0, finalBalance: 4 }), true);
  assert.equal(closeReturnedMoney(undefined), false);
});
