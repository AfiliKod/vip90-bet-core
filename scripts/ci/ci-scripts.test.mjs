import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLcov, mergeParsed, totals, toLcov, pct } from './lcov.mjs';
import { summarizeEslint } from './eslint-summary.mjs';
import { parsePackageTestScript, expandTestPatterns, tapCounts, formatSummary, parseArgs } from './run-tests-with-coverage.mjs';
import { listTrackedJsFiles } from './check-syntax.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const LCOV_A = `TN:
SF:server/src/a.js
FN:1,f
FNDA:1,f
FN:5,g
FNDA:0,g
BRDA:2,0,0,1
BRDA:2,0,1,-
DA:1,1
DA:2,1
DA:5,0
LF:3
LH:2
end_of_record
`;

const LCOV_B = `TN:
SF:server/src/a.js
FN:5,g
FNDA:3,g
BRDA:2,0,1,2
DA:5,3
DA:6,0
end_of_record
SF:server/src/b.js
DA:1,0
end_of_record
`;

test('lcov: parses, merges by summing hits, totals, and round-trips', () => {
  const merged = mergeParsed([parseLcov(LCOV_A), parseLcov(LCOV_B)]);
  const { total, files } = totals(merged);
  assert.deepEqual(files.get('server/src/a.js').lines, { found: 4, hit: 3 });
  assert.deepEqual(files.get('server/src/a.js').branches, { found: 2, hit: 2 });
  assert.deepEqual(files.get('server/src/a.js').functions, { found: 2, hit: 2 });
  assert.deepEqual(total.lines, { found: 5, hit: 3 });
  assert.equal(pct(total.lines), '60.0% (3/5)');
  assert.equal(pct({ found: 0, hit: 0 }), 'n/a');
  assert.deepEqual(totals(parseLcov(toLcov(merged))).total, total);
});

test('eslint-summary: counts errors, warnings and formats markdown table', () => {
  const sample = [
    {
      filePath: path.join(ROOT, 'server/src/ok.js'),
      errorCount: 0,
      warningCount: 0,
      messages: [],
    },
    {
      filePath: path.join(ROOT, 'server/src/warn.js'),
      errorCount: 0,
      warningCount: 2,
      messages: [
        { ruleId: 'no-unused-vars', severity: 1 },
        { ruleId: 'no-unused-vars', severity: 1 },
      ],
    },
    {
      filePath: path.join(ROOT, 'server/src/err.js'),
      errorCount: 1,
      warningCount: 0,
      messages: [{ ruleId: 'no-undef', severity: 2 }],
    },
  ];
  const s = summarizeEslint(sample, { title: 'Test Lint', root: ROOT, maxErrors: 0 });
  assert.equal(s.files, 3);
  assert.equal(s.errors, 1);
  assert.equal(s.warnings, 2);
  assert.match(s.markdown, /### Test Lint/);
  assert.match(s.markdown, /\*\*1 errors\*\*, 2 warnings/);
  assert.match(s.markdown, /`no-unused-vars \(warning\)` \| 2/);
  assert.match(s.markdown, /`no-undef \(error\)` \| 1/);
  assert.match(s.markdown, /Gate: at most 0 errors/);
});

test('run-tests-with-coverage: parses package.json scripts.test and expands patterns', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const { nodeFlags, patterns } = parsePackageTestScript(pkg.scripts.test);
  assert.ok(nodeFlags.includes('--experimental-test-module-mocks'));
  assert.ok(nodeFlags.includes('--import'));
  assert.ok(patterns.length > 0);
  const files = expandTestPatterns(patterns, ROOT);
  assert.ok(files.length > 50, `expected >50 test files, got ${files.length}`);
  assert.ok(files.includes('shared/route-matcher.test.js'));
});

test('run-tests-with-coverage: tapCounts reads last TAP summary block', () => {
  const tap = 'TAP version 13\n# tests 2\n# pass 2\n# fail 0\n# tests 12\n# pass 10\n# fail 1\n# cancelled 0\n# skipped 1\n# todo 0\n';
  assert.deepEqual(tapCounts(tap), { tests: 12, pass: 10, fail: 1, cancelled: 0, skipped: 1, todo: 0 });
  assert.deepEqual(tapCounts(''), { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 });
});

test('run-tests-with-coverage: parseArgs and formatSummary', () => {
  const opts = parseArgs(['--out', 'tmp-out', '--title', 'My Suite', '--no-preload', '--', 'shared/*.test.js']);
  assert.equal(opts.title, 'My Suite');
  assert.equal(opts.noPreload, true);
  assert.deepEqual(opts.files, ['shared/*.test.js']);

  const md = formatSummary({
    title: 'CORE',
    status: 0,
    filesCount: 3,
    counts: { tests: 10, pass: 9, fail: 0, skipped: 1, todo: 0, cancelled: 0 },
    cov: { lines: { found: 20, hit: 15 }, branches: { found: 4, hit: 2 }, functions: { found: 5, hit: 4 } },
  });
  assert.match(md, /\*\*10 tests\*\*/);
  assert.match(md, /\| Lines \| 75\.0% \(15\/20\) \|/);
});

test('run-tests-with-coverage: end-to-end run produces result.json, lcov.info and step summary', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-cov-test-'));
  const summaryFile = path.join(tmpDir, 'step-summary.md');
  const childEnv = { ...process.env, GITHUB_STEP_SUMMARY: summaryFile };
  delete childEnv.NODE_TEST_CONTEXT;
  try {
    const r = spawnSync(
      process.execPath,
      ['scripts/ci/run-tests-with-coverage.mjs', '--no-preload', '--out', tmpDir, '--', 'shared/route-matcher.test.js'],
      { cwd: ROOT, env: childEnv, encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr || r.stdout);
    const result = JSON.parse(fs.readFileSync(path.join(tmpDir, 'result.json'), 'utf8'));
    assert.equal(result.suite, 'core');
    assert.equal(result.files, 1);
    assert.ok(result.tests > 0);
    assert.equal(result.fail, 0);
    assert.ok(result.coverage && result.coverage.lines.found > 0, 'expected non-zero line coverage');
    assert.ok(fs.existsSync(path.join(tmpDir, 'lcov.info')));
    const stepSummary = fs.readFileSync(summaryFile, 'utf8');
    assert.match(stepSummary, /\| Lines \| \d+\.\d+% \(\d+\/\d+\) \|/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('check-syntax: lists tracked JS files and excludes server/src/premium', () => {
  const files = listTrackedJsFiles(ROOT);
  assert.ok(files.length > 100);
  assert.ok(files.every((f) => !f.startsWith('server/src/premium/')));
});
