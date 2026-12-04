'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

const TEXT_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.json', '.html', '.css', '.md', '.txt', '.ps1', '.cmd', '.sh', '.yml', '.yaml',
]);
const SKIP_FILES = new Set(['package-lock.json']);

function getCandidateFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    return out.split('\0').filter(Boolean);
  } catch {
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else files.push(path.relative(ROOT, full).replace(/\\/g, '/'));
      }
    };
    walk(ROOT);
    return files;
  }
}

function scanPrivacy(rootDir = ROOT) {
  const winHomeRe = new RegExp('([A-Za-z]:[/\\\\]{1,2}Users[/\\\\]{1,2}(?!user\\b|example\\b|<)[A-Za-z0-9._-]{2,})', 'g');
  const macHomeRe = new RegExp('(/Users/(?!user\\b|example\\b|<)[A-Za-z0-9._-]{2,})', 'g');
  const linuxHomeRe = new RegExp('(/home/(?!user\\b|example\\b|<)[A-Za-z0-9._-]{2,})', 'g');
  const tokenRe = new RegExp(
    '\\b(?:' +
      ['gh' + 'p', 'gh' + 'o', 'gh' + 'u', 'gh' + 's', 'gh' + 'r'].join('|') +
      ')_[A-Za-z0-9]{20,}\\b|\\b' +
      'github_' + 'pat_[A-Za-z0-9_]{20,}\\b|\\b' +
      's' + 'k-(?:proj-)?[A-Za-z0-9_-]{20,}\\b|\\b' +
      'AI' + 'za[0-9A-Za-z_-]{30,}\\b|-----BEGIN [A-Z ]*PRIVATE KEY-----',
    'g'
  );
  const emailRe = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  const allowedEmailDomains = ['@example.com', '@example.org', '@users.noreply.github.com'];

  const findings = [];
  for (const rel of getCandidateFiles()) {
    const base = path.basename(rel);
    if (SKIP_FILES.has(base)) continue;
    const ext = path.extname(rel).toLowerCase();
    if (!TEXT_EXTS.has(ext) && base !== '.gitignore') continue;
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) continue;
    const content = fs.readFileSync(full, 'utf8');
    const lines = content.split(/\r?\n/);

    lines.forEach((line, idx) => {
      const lineNo = idx + 1;
      for (const [label, re] of [
        ['windows-home-path', winHomeRe],
        ['macos-home-path', macHomeRe],
        ['linux-home-path', linuxHomeRe],
        ['secret-token', tokenRe],
      ]) {
        re.lastIndex = 0;
        if (re.test(line)) {
          findings.push({ file: rel, line: lineNo, kind: label });
        }
      }
      emailRe.lastIndex = 0;
      const emails = line.match(emailRe) || [];
      for (const em of emails) {
        const lower = em.toLowerCase();
        if (!allowedEmailDomains.some((d) => lower.endsWith(d))) {
          findings.push({ file: rel, line: lineNo, kind: 'email-address' });
        }
      }
    });
  }
  return findings;
}

test('public repo files contain no personal paths, emails, or secret tokens', () => {
  const findings = scanPrivacy(ROOT);
  assert.deepStrictEqual(findings, [], `Privacy leaks detected: ${JSON.stringify(findings)}`);
});

test('.gitignore excludes node_modules and dist build artifacts', () => {
  const gitignorePath = path.join(ROOT, '.gitignore');
  assert.ok(fs.existsSync(gitignorePath), '.gitignore must exist');
  const raw = fs.readFileSync(gitignorePath, 'utf8');
  assert.match(raw, /^node_modules\/?$/m);
  assert.match(raw, /^dist\/?$/m);
});
