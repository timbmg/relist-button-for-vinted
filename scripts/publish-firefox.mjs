// Submit a new version to addons.mozilla.org (AMO) for review, and keep the
// listing's privacy policy in step with PRIVACY.md.
//
//   node scripts/publish-firefox.mjs <unpacked Firefox package dir>
//   node scripts/publish-firefox.mjs --check     only sign in and show the listed versions
//
// Environment:
//   AMO_API_KEY, AMO_API_SECRET  from https://addons.mozilla.org/developers/addon/api/key/
//   AMO_APPROVAL_NOTES           optional notes for Mozilla's reviewers (not public)
//
// The version is submitted with `web-ext sign --channel=listed` as compatible
// with Firefox (desktop) only, with the CHANGELOG.md entry as release notes.
// If AMO already has this version, the upload is skipped.
// https://extensionworkshop.com/documentation/develop/web-ext-command-reference/#web-ext-sign
// https://mozilla.github.io/addons-server/topics/api/addons.html
import { spawnSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseNotes, root, versions } from './release-info.mjs';

const API = process.env.AMO_API_BASE || 'https://addons.mozilla.org/api/v5';

// PRIVACY.md as plain text for AMO's privacy policy field (no Markdown there):
// the title goes (AMO shows its own), the storage table becomes a list.
export function amoPrivacyText(markdown) {
  const out = [];
  for (const line of markdown.split('\n')) {
    if (/^# /.test(line)) continue;
    if (/^\|\s*-/.test(line) || /^\|\s*Entry\s*\|/.test(line)) continue;
    const row = line.match(/^\|(.+)\|\s*$/);
    if (row) {
      const [entry, purpose, kept] = row[1].split('|').map((c) => c.trim());
      out.push(`- ${entry}: ${purpose.replace(/\.$/, '')}. Kept for: ${kept.charAt(0).toLowerCase()}${kept.slice(1)}.`);
      continue;
    }
    out.push(line.replace(/^## /, ''));
  }
  return out
    .join('\n')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|[\s(])_(.+?)_(?=$|[\s.,)])/gm, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/<([a-z]+)>/g, '[$1]') // e.g. vinted.<country>: AMO would take it for an HTML tag
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// CHANGELOG bullets as plain text.
export function amoReleaseNotes(notes) {
  return notes.replace(/^- /gm, '• ').replace(/`([^`]+)`/g, '$1');
}

function jwt(key, secret) {
  const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ iss: key, jti: randomUUID(), iat: now, exp: now + 60 })}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

async function main() {
  const fail = (msg) => {
    console.error(`✗ ${msg}`);
    process.exit(1);
  };
  const summary = (line) => {
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  };

  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');
  const sourceDir = args.find((a) => !a.startsWith('--')) || (checkOnly ? root : null);
  if (!sourceDir) fail('usage: node scripts/publish-firefox.mjs <unpacked Firefox package dir> | --check');
  const { AMO_API_KEY: key, AMO_API_SECRET: secret } = process.env;
  if (!key || !secret) fail('AMO_API_KEY and AMO_API_SECRET must be set');

  const manifest = JSON.parse(readFileSync(path.join(sourceDir, 'manifest.json'), 'utf8'));
  const version = versions()['manifest.json'];
  if (manifest.version !== version) fail(`${sourceDir} holds version ${manifest.version}, the repo ${version}`);
  const guid = manifest.browser_specific_settings && manifest.browser_specific_settings.gecko && manifest.browser_specific_settings.gecko.id;
  if (!guid) fail('the manifest has no gecko id');
  if (manifest.browser_specific_settings.gecko_android && !checkOnly) {
    fail('the manifest declares Firefox for Android: submit that by hand after testing on Android (see RELEASE.md)');
  }
  const notes = releaseNotes(version);
  if (!notes && !checkOnly) fail(`CHANGELOG.md has no "## ${version}" section`);

  const addon = `${API}/addons/addon/${encodeURIComponent(guid)}`;
  async function call(method, url, body) {
    const headers = { Authorization: `JWT ${jwt(key, secret)}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data };
  }

  const authHint = (status) => (status === 401 || status === 403 ? ' Check AMO_API_KEY and AMO_API_SECRET.' : '');
  const wanted = amoPrivacyText(readFileSync(path.join(root, 'PRIVACY.md'), 'utf8'));
  async function privacyPolicyMatches() {
    const current = await call('GET', `${addon}/eula_policy/?show_source=true&lang=en-US`);
    if (current.status !== 200) fail(`GET privacy policy: HTTP ${current.status} ${JSON.stringify(current.data)}${authHint(current.status)}`);
    const policy = current.data && current.data.privacy_policy;
    const currentText = typeof policy === 'string' ? policy : policy && (policy['en-US'] ?? Object.values(policy)[0]);
    const norm = (s) => (s || '').replace(/\r\n/g, '\n').trim();
    return norm(currentText) === norm(wanted);
  }

  if (checkOnly) {
    // Listed versions of a non-public add-on are only shown to its developers.
    const list = await call('GET', `${addon}/versions/?filter=all_without_unlisted&page_size=5`);
    if (list.status !== 200) fail(`GET versions: HTTP ${list.status} ${JSON.stringify(list.data)}${authHint(list.status)}`);
    const shown = ((list.data && list.data.results) || []).map((v) => `${v.version} (${(v.file && v.file.status) || 'unknown'})`);
    summary(`Firefox Add-ons: credentials work. Listed versions, newest first: ${shown.join(', ') || 'none'}.`);
    summary(
      (await privacyPolicyMatches())
        ? 'Firefox Add-ons: privacy policy matches PRIVACY.md.'
        : 'Firefox Add-ons: privacy policy differs from PRIVACY.md; the next release updates it.'
    );
    return;
  }

  // 1. The version, unless AMO already has it ("v" makes AMO look it up by number).
  const existing = await call('GET', `${addon}/versions/v${version}/`);
  if (existing.status === 200) {
    const file = existing.data && existing.data.file;
    summary(`Firefox Add-ons: ${version} is already there (${(file && file.status) || 'unknown status'}). Upload skipped.`);
  } else if (existing.status === 404) {
    const dir = mkdtempSync(path.join(tmpdir(), 'amo-'));
    const metadataFile = path.join(dir, 'metadata.json');
    const versionMeta = { compatibility: ['firefox'], release_notes: { 'en-US': amoReleaseNotes(notes) } };
    if (process.env.AMO_APPROVAL_NOTES) versionMeta.approval_notes = process.env.AMO_APPROVAL_NOTES;
    writeFileSync(metadataFile, JSON.stringify({ version: versionMeta }));
    const bin = process.env.WEB_EXT_BIN || path.join(root, 'node_modules', '.bin', 'web-ext');
    const result = spawnSync(
      bin,
      ['sign', '--channel=listed', '--approval-timeout=0', `--source-dir=${sourceDir}`, `--artifacts-dir=${path.join(dir, 'artifacts')}`, `--amo-metadata=${metadataFile}`],
      {
        stdio: 'inherit',
        env: { ...process.env, WEB_EXT_API_KEY: key, WEB_EXT_API_SECRET: secret, ...(process.env.AMO_API_BASE ? { WEB_EXT_AMO_BASE_URL: `${API}/` } : {}) },
      }
    );
    if (result.status !== 0) fail(`web-ext sign failed (exit ${result.status ?? result.error})`);
    summary(`Firefox Add-ons: ${version} submitted for review (Firefox desktop only). It goes live once Mozilla's review passes.`);
  } else {
    fail(`GET version ${version}: HTTP ${existing.status} ${JSON.stringify(existing.data)}${authHint(existing.status)}`);
  }

  // 2. The privacy policy, if PRIVACY.md changed since it was last sent.
  if (await privacyPolicyMatches()) {
    summary('Firefox Add-ons: privacy policy already matches PRIVACY.md.');
  } else {
    const patched = await call('PATCH', `${addon}/eula_policy/`, { privacy_policy: { 'en-US': wanted } });
    if (patched.status !== 200) fail(`PATCH privacy policy: HTTP ${patched.status} ${JSON.stringify(patched.data)}`);
    summary('Firefox Add-ons: privacy policy updated from PRIVACY.md.');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
