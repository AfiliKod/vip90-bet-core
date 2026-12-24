/**
 * Process roles (config/role.js).
 * Run: node --test server/test/scaleRole.test.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { processRole, servesHttp, runsJobs, platformJobsEnabled } from '../src/config/role.js';

test('ROLE: all by default, web / worker, anything else refused', () => {
  assert.equal(processRole({}), 'all');
  assert.equal(processRole({ ROLE: ' Web ' }), 'web');
  assert.equal(processRole({ ROLE: 'worker' }), 'worker');
  assert.throws(() => processRole({ ROLE: 'api' }), /ROLE must be one of/);
});

test('what each role runs', () => {
  assert.deepEqual(['all', 'web', 'worker'].map((r) => [servesHttp(r), runsJobs(r)]), [[true, true], [true, false], [false, true]]);
});

test('PLATFORM_JOBS: on by default, off, anything else refused', () => {
  assert.equal(platformJobsEnabled({}), true);
  assert.equal(platformJobsEnabled({ PLATFORM_JOBS: 'off' }), false);
  assert.equal(platformJobsEnabled({ PLATFORM_JOBS: 'ON' }), true);
  assert.throws(() => platformJobsEnabled({ PLATFORM_JOBS: 'maybe' }), /PLATFORM_JOBS/);
});
