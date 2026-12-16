// Upload a new version to the Chrome Web Store and submit it for review,
// with the Chrome Web Store API v2 and a service account.
//
//   node scripts/publish-chrome.mjs dist/relist-button-for-vinted-<version>-chrome.zip
//   node scripts/publish-chrome.mjs --check     only sign in and show the item's status
//
// Environment:
//   CWS_SERVICE_ACCOUNT_KEY  the service account's JSON key (the whole file)
//   CWS_PUBLISHER_ID         Developer Dashboard → Publisher → Settings
//   CWS_ITEM_ID              the extension's 32-letter id
//
// If the store already has this version (published or in review), it does nothing.
// https://developer.chrome.com/docs/webstore/using-api
import { createSign } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { versions } from './release-info.mjs';

const API = process.env.CWS_API_BASE || 'https://chromewebstore.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';
const POLL_MS = Number(process.env.CWS_POLL_MS) || 5000;
const POLL_TRIES = 24; // two minutes

const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};
const summary = (line) => {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
};
const b64url = (data) => Buffer.from(data).toString('base64url');

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const zipPath = args.find((a) => !a.startsWith('--'));
if (!zipPath && !checkOnly) fail('usage: node scripts/publish-chrome.mjs <zip> | --check');
for (const name of ['CWS_SERVICE_ACCOUNT_KEY', 'CWS_PUBLISHER_ID', 'CWS_ITEM_ID']) {
  if (!process.env[name]) fail(`${name} is not set`);
}
let key;
try {
  key = JSON.parse(process.env.CWS_SERVICE_ACCOUNT_KEY);
} catch {
  fail('CWS_SERVICE_ACCOUNT_KEY is not JSON: paste the whole key file');
}
if (!key.client_email || !key.private_key) fail('CWS_SERVICE_ACCOUNT_KEY has no client_email or private_key');

const version = versions()['manifest.json'];
const zip = checkOnly ? null : readFileSync(zipPath);
const item = `publishers/${process.env.CWS_PUBLISHER_ID}/items/${process.env.CWS_ITEM_ID}`;

// A service account signs a JWT and trades it for an access token.
async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  const tokenUrl = process.env.CWS_TOKEN_URL || key.token_uri || 'https://oauth2.googleapis.com/token';
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(
    JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: tokenUrl, iat: now, exp: now + 3600 })
  )}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(key.private_key, 'base64url');
  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || !data.access_token) fail(`no access token (HTTP ${res.status}): ${JSON.stringify(data)}`);
  return data.access_token;
}

const token = await accessToken();

async function call(method, url, body, headers = {}) {
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...headers }, body });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const hint =
      res.status === 403 || res.status === 404
        ? ' Is the service account added under Account in the Developer Dashboard, and are the publisher and item ids right?'
        : '';
    fail(`${method} ${url.replace(API, '')}: HTTP ${res.status} ${JSON.stringify(data)}${hint}`);
  }
  return data;
}

const fetchStatus = () => call('GET', `${API}/v2/${item}:fetchStatus`);
const channelVersions = (rev) => ((rev && rev.distributionChannels) || []).map((c) => c.crxVersion);

const status = await fetchStatus();
if (checkOnly) {
  const describe = (rev) => (rev ? `${channelVersions(rev).join(', ') || 'no version'} (${rev.state})` : 'none');
  summary(
    `Chrome Web Store: credentials work. Published: ${describe(status.publishedItemRevisionStatus)}. ` +
      `Submitted: ${describe(status.submittedItemRevisionStatus)}.` +
      (status.takenDown ? ' The item is TAKEN DOWN: see the dashboard.' : '') +
      (status.warned ? ' The item has a policy WARNING: see the dashboard.' : '')
  );
  process.exit(0);
}
for (const [label, rev] of [['published', status.publishedItemRevisionStatus], ['submitted', status.submittedItemRevisionStatus]]) {
  if (channelVersions(rev).includes(version)) {
    summary(`Chrome Web Store: ${version} is already ${label} (${rev.state}). Nothing to do.`);
    process.exit(0);
  }
}
if (status.takenDown) fail('the item is taken down; see the Developer Dashboard');

console.log(`Uploading ${zipPath} (${zip.length} bytes) as ${version}…`);
const upload = await call('POST', `${API}/upload/v2/${item}:upload`, zip, { 'Content-Type': 'application/zip' });
let state = upload && upload.uploadState;
for (let i = 0; state === 'IN_PROGRESS' && i < POLL_TRIES; i++) {
  await new Promise((r) => setTimeout(r, POLL_MS));
  state = (await fetchStatus()).lastAsyncUploadState;
}
if (state !== 'SUCCEEDED') fail(`upload ended as ${state}: ${JSON.stringify(upload)}`);
if (upload.crxVersion && upload.crxVersion !== version) fail(`the store read version ${upload.crxVersion} from the package, expected ${version}`);

const published = await call('POST', `${API}/v2/${item}:publish`, JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }), {
  'Content-Type': 'application/json',
});
summary(`Chrome Web Store: ${version} uploaded and submitted (${published.state}). It goes live once Google's review passes.`);
for (const w of (published.warningInfo && published.warningInfo.warnings) || []) {
  summary(`- warning ${w.reason}: ${w.description}`);
}
