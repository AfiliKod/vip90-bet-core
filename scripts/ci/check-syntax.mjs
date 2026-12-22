#!/usr/bin/env node
/**
 * `node --check` on every tracked JavaScript file that Node runs in CORE
 * (server, shared, scripts, installer, client build scripts, console tests).
 * A syntax error fails CI. React/JSX sources are excluded because Node does not parse JSX.
 *
 *   node scripts/ci/check-syntax.mjs
 */
import { execFile, execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const PATTERNS = [
  'app.js',
  'server/src',
  'server/scripts',
  'server/test',
  'server/migrations',
  'shared',
  'scripts',
  'installer',
  'client/scripts',
  'console/test',
];

// Known-broken tracked files nothing runs. Keep empty unless a file is intentionally skipped with a reason.
export const SKIP = new Map();

export function listTrackedJsFiles(root = ROOT, patterns = PATTERNS) {
  return execFileSync('git', ['ls-files', '-z', '--', ...patterns], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((f) => /\.(c|m)?js$/.test(f) && !SKIP.has(f));
}

function checkFile(file, root = ROOT) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--check', file], { cwd: root }, (err, _out, stderr) => {
      resolve(err ? { file, stderr } : null);
    });
  });
}

async function main() {
  const files = listTrackedJsFiles();
  const failures = [];
  const queue = [...files];
  await Promise.all(
    Array.from({ length: Math.max(2, os.availableParallelism()) }, async () => {
      while (queue.length) {
        const res = await checkFile(queue.shift());
        if (res) failures.push(res);
      }
    }),
  );

  for (const [file, why] of SKIP) {
    console.log(`::warning title=Syntax check skipped::${file} - ${why}`);
  }
  for (const { file, stderr } of failures) {
    const first = stderr.split('\n').find((l) => /Error/.test(l)) || stderr.trim().split('\n')[0];
    console.log(`::error file=${file},title=Syntax error::${first}`);
    console.log(stderr);
  }
  console.log(`node --check: ${files.length} files, ${failures.length} with syntax errors, ${SKIP.size} skipped.`);
  process.exit(failures.length ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
