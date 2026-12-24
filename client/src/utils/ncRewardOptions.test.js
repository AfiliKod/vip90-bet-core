import { it } from 'node:test';
import assert from 'node:assert/strict';
import { promotionTypeOptions, defaultPromotionType, showsEntryFeeFields } from './ncRewardOptions.js';

const TYPES = ['welcome', 'freeBet', 'reload', 'trial'];

it('custodial tenants keep every promotion type', () => {
  assert.deepEqual(promotionTypeOptions(TYPES), TYPES);
  assert.deepEqual(promotionTypeOptions(TYPES, { noncustodial: false, currentType: 'reload' }), TYPES);
  assert.equal(defaultPromotionType(TYPES), 'welcome');
});

it('noncustodial tenants get no deposit-match type for a new promotion', () => {
  assert.deepEqual(promotionTypeOptions(TYPES, { noncustodial: true }), ['freeBet', 'reload', 'trial']);
  assert.equal(defaultPromotionType(TYPES, { noncustodial: true }), 'freeBet');
  assert.deepEqual(promotionTypeOptions(TYPES, { noncustodial: true, currentType: 'reload' }), ['freeBet', 'reload', 'trial']);
});

it('an existing deposit-match promotion keeps its type in the editor', () => {
  assert.deepEqual(promotionTypeOptions(TYPES, { noncustodial: true, currentType: 'welcome' }), TYPES);
});

it('entry-fee fields are hidden for noncustodial tenants unless the tournament already has a fee', () => {
  assert.equal(showsEntryFeeFields(), true);
  assert.equal(showsEntryFeeFields({ noncustodial: false, entryFee: 0 }), true);
  assert.equal(showsEntryFeeFields({ noncustodial: true, entryFee: 0 }), false);
  assert.equal(showsEntryFeeFields({ noncustodial: true, entryFee: '' }), false);
  assert.equal(showsEntryFeeFields({ noncustodial: true, entryFee: 25 }), true);
});
