#!/usr/bin/env node
/**
 * Turns an ESLint JSON report into a short Markdown section of $GITHUB_STEP_SUMMARY (and stdout).
 *
 *   node scripts/ci/eslint-summary.mjs <eslint.json> <title> [--max-errors N]
 *
 * Without --max-errors it only reports (exit 0). With it, it fails when the report has more errors
 * or when no JSON report was written.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function summarizeEslint(results, { title = 'ESLint', root = process.env.GITHUB_WORKSPACE || process.cwd(), maxErrors = null } = {}) {
  let errors = 0;
  let warnings = 0;
  const byRule = new Map();
  const byFile = [];
  for (const r of results) {
    errors += r.errorCount;
    warnings += r.warningCount;
    if (r.errorCount || r.warningCount) {
      byFile.push([path.relative(root, r.filePath), r.errorCount, r.warningCount]);
    }
    for (const m of r.messages) {
      const key = `${m.ruleId || '(parse error)'} (${m.severity === 2 ? 'error' : 'warning'})`;
      byRule.set(key, (byRule.get(key) || 0) + 1);
    }
  }
  const lines = [
    `### ${title}`,
    '',
    `${errors ? '❌' : '✅'} ${results.length} files checked: **${errors} errors**, ${warnings} warnings.${maxErrors === null ? ' (report only)' : ` Gate: at most ${maxErrors} errors.`}`,
  ];
  if (byRule.size) {
    lines.push('', '| Rule | Count |', '|---|---|');
    for (const [rule, n] of [...byRule].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
      lines.push(`| \`${rule}\` | ${n} |`);
    }
  }
  if (byFile.length) {
    lines.push('', '<details><summary>Files with findings</summary>', '', '| File | Errors | Warnings |', '|---|---|---|');
    for (const [f, e, w] of byFile.sort((a, b) => b[1] - a[1] || b[2] - a[2] || a[0].localeCompare(b[0])).slice(0, 25)) {
      lines.push(`| \`${f}\` | ${e} | ${w} |`);
    }
    lines.push('', '</details>');
  }
  return { errors, warnings, files: results.length, markdown: `${lines.join('\n')}\n\n` };
}

function main() {
  const [file, title = 'ESLint', ...rest] = process.argv.slice(2);
  const maxIdx = rest.indexOf('--max-errors');
  const maxErrors = maxIdx >= 0 ? Number(rest[maxIdx + 1]) : null;

  let results = [];
  try {
    results = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    const md = `### ${title}\n\n⚠️ No ESLint report (${e.code || e.message}); see the step log.\n\n`;
    console.log(md);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
    process.exit(maxErrors === null ? 0 : 1);
  }

  const summary = summarizeEslint(results, { title, maxErrors });
  console.log(summary.markdown);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.markdown);
  if (maxErrors !== null && summary.errors > maxErrors) {
    console.log(`::error title=${title}::${summary.errors} errors > ${maxErrors}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
