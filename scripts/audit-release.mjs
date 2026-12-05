import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function collectJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out);
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

const checks = [];
function record(name, ok, detail) {
  checks.push({ name, ok, detail });
  const tag = ok ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${name}: ${detail}`);
}

// 1. Syntax check across src/ and test/
try {
  const jsFiles = [...collectJsFiles(path.join(ROOT, 'src')), ...collectJsFiles(path.join(ROOT, 'test'))];
  for (const file of jsFiles) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
  record('syntax-check', true, `${jsFiles.length} JS files checked`);
} catch (err) {
  record('syntax-check', false, err.stderr?.toString() || err.message);
}

// 2. Version & download link sync check between package.json, README.md, and docs/index.html
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const docsPath = path.join(ROOT, 'docs', 'index.html');
  const readmePath = path.join(ROOT, 'README.md');
  const docsHtml = fs.readFileSync(docsPath, 'utf8');
  const readmeMd = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, 'utf8') : '';
  const hasDownloadLink = /releases\/(?:latest\/download|download\/v[^/]+)\/AGY-Team-Console-win32-x64\.zip/.test(docsHtml);
  const expectedVer = `v${pkg.version}`;
  const docsVersionMatched = docsHtml.includes(expectedVer);
  const readmeVersionMatched = readmeMd.includes(expectedVer);
  if (!hasDownloadLink) {
    record('docs-release-check', false, 'Missing latest release .zip download link in docs/index.html');
  } else if (!docsVersionMatched || !readmeVersionMatched) {
    const missing = [
      !docsVersionMatched ? 'docs/index.html' : null,
      !readmeVersionMatched ? 'README.md' : null,
    ].filter(Boolean);
    record(
      'docs-release-check',
      false,
      `Version mismatch: package.json is ${expectedVer}, missing ${expectedVer} in ${missing.join(', ')}`
    );
  } else {
    record('docs-release-check', true, `${expectedVer} synced across package.json, README.md, docs/index.html and download link present`);
  }
} catch (err) {
  record('docs-release-check', false, err.message);
}

// 3. Privacy & unit test suite
try {
  const testFiles = collectJsFiles(path.join(ROOT, 'test')).filter((f) => f.endsWith('.test.js'));
  const out = execFileSync(process.execPath, ['--test', ...testFiles], { cwd: ROOT, encoding: 'utf8' });
  const passMatch = out.match(/pass\s+(\d+)/);
  const failMatch = out.match(/fail\s+(\d+)/);
  const passed = passMatch ? Number(passMatch[1]) : 0;
  const failed = failMatch ? Number(failMatch[1]) : 0;
  record('unit-and-privacy-tests', failed === 0 && passed > 0, `${passed} passed, ${failed} failed`);
} catch (err) {
  record('unit-and-privacy-tests', false, err.stdout?.toString() || err.stderr?.toString() || err.message);
}

const failedChecks = checks.filter((c) => !c.ok);
if (failedChecks.length > 0) {
  console.error(`\nAudit failed (${failedChecks.length} check(s) failed).`);
  process.exit(1);
}
console.log(`\nAll ${checks.length} pre-release audit checks passed.`);
