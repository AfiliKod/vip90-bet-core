#!/usr/bin/env node
/**
 * Runs CORE's existing `npm test` suite with Node's built-in coverage and writes a summary
 * (total test count + line/branch/function coverage) to stdout, <out>/summary.md,
 * <out>/result.json, and $GITHUB_STEP_SUMMARY.
 *
 *   node scripts/ci/run-tests-with-coverage.mjs [--out <dir>] [--title <heading>] [-- <files...>]
 *
 * Without explicit file arguments after `--`, reads `scripts.test` from package.json so the
 * test list stays in one place (no duplicate globs).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarizeLcov, pct } from './lcov.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const COVERAGE_INCLUDE = [
  'server/src/**',
  'client/src/**',
  'console/src/**',
  'shared/**',
  'scripts/**',
];

const COVERAGE_EXCLUDE = [
  '**/*.test.*',
  '**/__tests__/**',
  'server/src/premium/**',
];

/** Extracts node flags and test globs from package.json's `scripts.test` command string. */
export function parsePackageTestScript(cmd) {
  const tokens = cmd.trim().split(/\s+/).filter(Boolean);
  if (tokens[0] !== 'node') {
    throw new Error(`Expected scripts.test to start with "node", got: ${cmd}`);
  }
  const nodeFlags = [];
  const patterns = [];
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--test') continue;
    if (t === '--import' && i + 1 < tokens.length) {
      nodeFlags.push(t, tokens[++i]);
    } else if (t.startsWith('--')) {
      nodeFlags.push(t);
    } else {
      patterns.push(t);
    }
  }
  return { nodeFlags, patterns };
}

/** Expands file globs relative to `root` into a sorted, deduplicated list of repo-relative paths. */
export function expandTestPatterns(patterns, root = ROOT) {
  const seen = new Set();
  for (const pattern of patterns) {
    if (/[*?[\]{}]/.test(pattern)) {
      for (const match of fs.globSync(pattern, { cwd: root })) {
        seen.add(match.split(path.sep).join('/'));
      }
    } else if (fs.existsSync(path.resolve(root, pattern))) {
      seen.add(pattern.split(path.sep).join('/'));
    }
  }
  return [...seen].sort();
}

/** Reads the last `# tests N`, `# pass N`, ... summary lines of a TAP stream. */
export function tapCounts(tap) {
  const counts = { tests: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0 };
  for (const key of Object.keys(counts)) {
    const all = [...tap.matchAll(new RegExp(`^# ${key} (\\d+)$`, 'gm'))];
    if (all.length) counts[key] = Number(all.at(-1)[1]);
  }
  return counts;
}

export function formatSummary({ title, status, filesCount, counts, cov }) {
  const lines = [
    `### ${title}`,
    '',
    `${status === 0 ? '✅' : '❌'} **${counts.tests} tests** (${counts.pass} pass, ${counts.fail} fail, ${counts.skipped} skipped, ${counts.todo} todo, ${counts.cancelled} cancelled) across ${filesCount} files.`,
    '',
  ];
  if (cov) {
    lines.push(
      '| Metric | Coverage |',
      '|---|---|',
      `| Lines | ${pct(cov.lines)} |`,
      `| Branches | ${pct(cov.branches)} |`,
      `| Functions | ${pct(cov.functions)} |`,
      '',
      'Coverage counts only source files loaded during the test run (`server/src/premium/**` and test files excluded).',
      '',
    );
  } else {
    lines.push('No lcov coverage report produced.', '');
  }
  return `${lines.join('\n')}\n`;
}

export function parseArgs(argv) {
  const opts = { out: path.join(ROOT, 'coverage-out', 'core'), title: 'CORE test and coverage summary', files: [], noPreload: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      opts.files.push(...argv.slice(i + 1));
      break;
    } else if (arg === '--out') {
      opts.out = path.resolve(argv[++i]);
    } else if (arg === '--title') {
      opts.title = argv[++i];
    } else if (arg === '--no-preload') {
      opts.noPreload = true;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      opts.files.push(arg);
    }
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const parsed = parsePackageTestScript(pkg.scripts.test);
  const nodeFlags = opts.noPreload
    ? parsed.nodeFlags.filter((f, idx, arr) => f !== '--import' && arr[idx - 1] !== '--import')
    : parsed.nodeFlags;
  const files = opts.files.length ? expandTestPatterns(opts.files, ROOT) : expandTestPatterns(parsed.patterns, ROOT);

  if (!files.length) {
    console.error('::error title=No test files::No test files matched.');
    process.exit(1);
  }

  fs.mkdirSync(opts.out, { recursive: true });
  const tapFile = path.join(opts.out, 'results.tap');
  const lcovFile = path.join(opts.out, 'lcov.info');

  const nodeArgs = [
    '--test',
    ...nodeFlags,
    '--test-reporter=spec',
    '--test-reporter-destination=stdout',
    '--test-reporter=tap',
    `--test-reporter-destination=${tapFile}`,
    '--experimental-test-coverage',
    '--test-reporter=lcov',
    `--test-reporter-destination=${lcovFile}`,
    ...COVERAGE_INCLUDE.map((g) => `--test-coverage-include=${g}`),
    ...COVERAGE_EXCLUDE.map((g) => `--test-coverage-exclude=${g}`),
    ...files,
  ];

  const run = spawnSync(process.execPath, nodeArgs, { cwd: ROOT, env: process.env, stdio: 'inherit' });
  const status = run.status ?? 1;
  if (run.error) console.error(run.error);

  const counts = fs.existsSync(tapFile) ? tapCounts(fs.readFileSync(tapFile, 'utf8')) : tapCounts('');
  const cov = fs.existsSync(lcovFile) ? summarizeLcov(fs.readFileSync(lcovFile, 'utf8')).total : null;
  const result = { suite: 'core', files: files.length, ...counts, status, coverage: cov };
  fs.writeFileSync(path.join(opts.out, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);

  const md = formatSummary({ title: opts.title, status, filesCount: files.length, counts, cov });
  fs.writeFileSync(path.join(opts.out, 'summary.md'), md);
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  }
  process.exit(status);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
