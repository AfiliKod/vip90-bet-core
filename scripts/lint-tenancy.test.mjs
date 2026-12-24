import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRunAsPlatformUsage, checkControllerQueries, runLint } from './lint-tenancy.mjs';

test('checkRunAsPlatformUsage permits allow-listed files', () => {
  const code = "import { runAsPlatform } from './context.js'; runAsPlatform('test-reason', fn);";
  const allowedFile = 'server/src/services/tenantDailyStat.js';
  const errors = checkRunAsPlatformUsage(allowedFile, code);
  assert.equal(errors.length, 0);
});

test('checkRunAsPlatformUsage flags unauthorized file usage', () => {
  const code = "import { runAsPlatform } from '../tenancy/context.js'; runAsPlatform('leak', fn);";
  const forbiddenFile = 'server/src/controllers/promotions.js';
  const errors = checkRunAsPlatformUsage(forbiddenFile, code);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /runAsPlatform is not permitted in server\/src\/controllers\/promotions\.js/);
});

test('checkRunAsPlatformUsage allows module test code and still checks module production code', () => {
  const code = "runAsPlatform('fixture', fn);";
  for (const file of [
    'server/src/premium/nc/server/test/nc/multiOperatorMatrix.test.js',
    'server/src/premium/nc/server/test/helpers/fixtures.js',
    'server/src/premium/inhouse-provider/engine/test/rounds.test.mjs',
    'server/src/premium/betting/src/oddsSync.test.js',
  ]) assert.deepEqual(checkRunAsPlatformUsage(file, code), [], file);
  for (const file of [
    'server/src/premium/nc/server/src/services/ncStack.js',
    'server/src/premium/nc/server/src/testing.js',
    'server/src/premium/test/escape.js',
    'server/src/premium/nc/server/src/services/latest.js',
    'client/src/test/x.js',
  ]) assert.equal(checkRunAsPlatformUsage(file, code).length, 1, file);
});

test('checkControllerQueries flags bare Model.collection access on tenant models', () => {
  const code = "const users = await User.collection.find({});";
  const file = 'server/src/controllers/testController.js';
  const errors = checkControllerQueries(file, code);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /bare collection access prohibited/);
});

test('controller id lookups must use tenantFilter, except catalog models', async () => {
  const { checkControllerQueries } = await import('./lint-tenancy.mjs');
  assert.equal(checkControllerQueries('server/src/controllers/x.js', 'await User.findById(req.params.id)').length, 1);
  assert.equal(checkControllerQueries('server/src/controllers/x.js', 'await User.findOne(tenantFilter(req, { _id: req.params.id }))').length, 0);
  assert.equal(checkControllerQueries('server/src/controllers/x.js', 'await Event.findById(req.params.id)').length, 0);
  assert.equal(checkControllerQueries('server/src/services/x.js', 'await User.findById(req.params.id)').length, 0);
});


test('runLint skips live MongoDB runtime files and still checks source files', () => {
  const root = mkdtempSync(join(tmpdir(), 'tenancy-lint-'));
  try {
    mkdirSync(join(root, '.test-mongo', 'data'), { recursive: true });
    // A removed WiredTiger file must never be statted during the source walk.
    symlinkSync('removed-index.wt', join(root, '.test-mongo', 'data', 'index.wt'));
    assert.deepEqual(runLint(root), []);
    const controllers = join(root, 'server', 'src', 'controllers');
    mkdirSync(controllers, { recursive: true });
    writeFileSync(join(controllers, 'example.js'), 'await User.findById(req.params.id);');
    assert.equal(runLint(root).length, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
