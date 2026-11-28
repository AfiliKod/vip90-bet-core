import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

delete process.env.TENANCY_MODE;
delete process.env.TENANCY_ENFORCEMENT;
const { default: User } = await import('../src/models/User.js');

before(async () => {
  await mongoose.connect('mongodb://127.0.0.1:27017/core_test_t21_single');
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('S2: unset mode retains all six legacy unique definitions and rejects duplicate email across tenantIds', async () => {
  const indexes = await User.collection.listIndexes().toArray();
  for (const field of ['username', 'email', 'walletAddress', 'phone', 'googleId', 'telegramId']) {
    assert.equal(indexes.find(i => i.name === `${field}_1`)?.unique, true, field);
  }
  assert.equal(indexes.find(i => i.name === 'palaceUserCode_1')?.unique, undefined);
  await User.create({ tenantId: new mongoose.Types.ObjectId(), username: 'first', email: 'shared@single.example.com', password: 'TestPassword123' });
  await assert.rejects(
    User.create({ tenantId: new mongoose.Types.ObjectId(), username: 'second', email: 'shared@single.example.com', password: 'TestPassword123' }),
    e => e.code === 11000 && e.keyPattern.email === 1,
  );
});
