// Tests for the store publishing scripts, against a local mock of Google's
// token endpoint, the Chrome Web Store API v2 and the addons.mozilla.org API v5.
// Nothing here talks to the real stores.
//
// Usage: npm run test:publish
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, createVerify, generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { amoPrivacyText } from '../scripts/publish-firefox.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8')).version;
const PRIVACY = amoPrivacyText(readFileSync(path.join(root, 'PRIVACY.md'), 'utf8'));
const tmp = mkdtempSync(path.join(tmpdir(), 'publish-test-'));

// --- mock server -------------------------------------------------------------

let handler = () => ({ status: 500, body: {} });
const requests = [];
const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const r = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
    requests.push(r);
    const { status, body } = handler(r);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

function run(script, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'scripts', script), ...args], {
      env: { PATH: process.env.PATH, ...env },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => resolve({ code, out }));
  });
}

let failures = 0;
async function step(name, fn) {
  requests.length = 0;
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures++;
    console.log(`  ✗ ${name}\n    ${String(err.stack || err).split('\n').slice(0, 6).join('\n    ')}`);
  }
}

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

// --- Chrome Web Store ----------------------------------------------------------

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const serviceAccount = {
  type: 'service_account',
  client_email: 'publisher@project.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  token_uri: `${BASE}/token`,
};
const zipPath = path.join(tmp, 'chrome.zip');
writeFileSync(zipPath, Buffer.from('PK\u0003\u0004 not really a zip'));
const chromeEnv = {
  CWS_SERVICE_ACCOUNT_KEY: JSON.stringify(serviceAccount),
  CWS_PUBLISHER_ID: 'pub-1',
  CWS_ITEM_ID: 'item-1',
  CWS_API_BASE: BASE,
  CWS_POLL_MS: '20',
};
const ITEM = '/v2/publishers/pub-1/items/item-1';
const published = (v, state = 'PUBLISHED') => ({ state, distributionChannels: [{ deployPercentage: 100, crxVersion: v }] });

function chromeStore({ status = {}, upload = { uploadState: 'SUCCEEDED', crxVersion: VERSION }, asyncStates = [] } = {}) {
  const queue = [...asyncStates];
  return (r) => {
    if (r.url === '/token') return { status: 200, body: { access_token: 'tok-123', expires_in: 3600, token_type: 'Bearer' } };
    if (r.headers.authorization !== 'Bearer tok-123') return { status: 401, body: { error: 'unauthenticated' } };
    if (r.method === 'GET' && r.url === `${ITEM}:fetchStatus`) {
      return { status: 200, body: { itemId: 'item-1', ...status, ...(queue.length ? { lastAsyncUploadState: queue.shift() } : {}) } };
    }
    if (r.method === 'POST' && r.url === `/upload${ITEM}:upload`) return { status: 200, body: { itemId: 'item-1', ...upload } };
    if (r.method === 'POST' && r.url === `${ITEM}:publish`) return { status: 200, body: { itemId: 'item-1', state: 'PENDING_REVIEW' } };
    return { status: 404, body: { error: `unexpected ${r.method} ${r.url}` } };
  };
}

console.log('Chrome Web Store (publish-chrome.mjs)');

await step('new version: token from a signed JWT, upload, wait for it, submit for review', async () => {
  handler = chromeStore({
    status: { publishedItemRevisionStatus: published('1.1.0') },
    upload: { uploadState: 'IN_PROGRESS' },
    asyncStates: [undefined, 'IN_PROGRESS', 'SUCCEEDED'],
  });
  const { code, out } = await run('publish-chrome.mjs', [zipPath], chromeEnv);
  assert.equal(code, 0, out);
  assert.match(out, new RegExp(`${VERSION.replace(/\./g, '\\.')} uploaded and submitted \\(PENDING_REVIEW\\)`));

  const token = requests.find((r) => r.url === '/token');
  const form = new URLSearchParams(token.body.toString());
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [h, p, s] = form.get('assertion').split('.');
  assert.deepEqual(decode(h), { alg: 'RS256', typ: 'JWT' });
  const claims = decode(p);
  assert.equal(claims.iss, serviceAccount.client_email);
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/chromewebstore');
  assert.equal(claims.aud, `${BASE}/token`);
  assert.equal(claims.exp - claims.iat, 3600);
  assert.ok(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, s, 'base64url'), 'JWT signed with the key');

  const upload = requests.find((r) => r.url.endsWith(':upload'));
  assert.equal(upload.url, `/upload${ITEM}:upload`);
  assert.deepEqual(upload.body, readFileSync(zipPath), 'the zip is the request body');
  const publish = requests.find((r) => r.url.endsWith(':publish'));
  assert.deepEqual(JSON.parse(publish.body), { publishType: 'DEFAULT_PUBLISH' });
  assert.deepEqual(
    requests.map((r) => `${r.method} ${r.url.split(':').pop()}`),
    ['POST /token', 'GET fetchStatus', 'POST upload', 'GET fetchStatus', 'GET fetchStatus', 'POST publish'],
    'polls until the upload succeeded'
  );
});

await step('version already in review: nothing uploaded', async () => {
  handler = chromeStore({ status: { publishedItemRevisionStatus: published('1.1.0'), submittedItemRevisionStatus: published(VERSION, 'PENDING_REVIEW') } });
  const { code, out } = await run('publish-chrome.mjs', [zipPath], chromeEnv);
  assert.equal(code, 0, out);
  assert.match(out, /already submitted \(PENDING_REVIEW\)\. Nothing to do\./);
  assert.ok(!requests.some((r) => /:upload|:publish/.test(r.url)));
});

await step('version already published: nothing uploaded', async () => {
  handler = chromeStore({ status: { publishedItemRevisionStatus: published(VERSION) } });
  const { code, out } = await run('publish-chrome.mjs', [zipPath], chromeEnv);
  assert.equal(code, 0, out);
  assert.match(out, /already published/);
});

await step('a failed upload stops before publishing', async () => {
  handler = chromeStore({ upload: { uploadState: 'FAILED' } });
  const { code, out } = await run('publish-chrome.mjs', [zipPath], chromeEnv);
  assert.equal(code, 1);
  assert.match(out, /upload ended as FAILED/);
  assert.ok(!requests.some((r) => r.url.endsWith(':publish')));
});

await step('no access to the item: explains what to check', async () => {
  handler = (r) => (r.url === '/token' ? { status: 200, body: { access_token: 'tok-123' } } : { status: 403, body: { error: { code: 403 } } });
  const { code, out } = await run('publish-chrome.mjs', [zipPath], chromeEnv);
  assert.equal(code, 1);
  assert.match(out, /HTTP 403.*service account added under Account/);
});

await step('--check: signs in and reports the status, uploads nothing', async () => {
  handler = chromeStore({ status: { publishedItemRevisionStatus: published('1.1.0'), submittedItemRevisionStatus: published('1.1.2', 'PENDING_REVIEW') } });
  const { code, out } = await run('publish-chrome.mjs', ['--check'], chromeEnv);
  assert.equal(code, 0, out);
  assert.match(out, /credentials work\. Published: 1\.1\.0 \(PUBLISHED\)\. Submitted: 1\.1\.2 \(PENDING_REVIEW\)\./);
  assert.deepEqual(requests.map((r) => `${r.method} ${r.url.split(':').pop()}`), ['POST /token', 'GET fetchStatus']);
});

await step('--check with a wrong item or publisher: explains what to check', async () => {
  handler = (r) => (r.url === '/token' ? { status: 200, body: { access_token: 'tok-123' } } : { status: 404, body: { error: { code: 404 } } });
  const { code, out } = await run('publish-chrome.mjs', ['--check'], chromeEnv);
  assert.equal(code, 1);
  assert.match(out, /HTTP 404.*publisher and item ids right/);
});

await step('missing or broken key: clear message, no request', async () => {
  const { code, out } = await run('publish-chrome.mjs', [zipPath], { ...chromeEnv, CWS_SERVICE_ACCOUNT_KEY: 'not json' });
  assert.equal(code, 1);
  assert.match(out, /not JSON/);
  assert.equal(requests.length, 0);
});

// --- Firefox Add-ons -----------------------------------------------------------

const GUID = 'relist-button-for-vinted@extension';
const sourceDir = path.join(tmp, 'firefox');
mkdirSync(sourceDir);
const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
writeFileSync(path.join(sourceDir, 'manifest.json'), JSON.stringify(manifest));

// Stand-in for web-ext: records what it was given.
const fakeWebExt = path.join(tmp, 'fake-web-ext.mjs');
writeFileSync(
  fakeWebExt,
  `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const meta = args.find((a) => a.startsWith('--amo-metadata='));
writeFileSync(process.env.FAKE_LOG, JSON.stringify({
  args,
  metadata: meta ? JSON.parse(readFileSync(meta.split('=')[1], 'utf8')) : null,
  key: process.env.WEB_EXT_API_KEY,
  secretSet: !!process.env.WEB_EXT_API_SECRET,
}));
process.exit(Number(process.env.FAKE_EXIT || 0));
`
);
chmodSync(fakeWebExt, 0o755);
const fakeLog = path.join(tmp, 'web-ext.json');
const firefoxEnv = {
  AMO_API_KEY: 'user:1:2',
  AMO_API_SECRET: 'shh-secret',
  AMO_API_BASE: `${BASE}/api/v5`,
  WEB_EXT_BIN: fakeWebExt,
  FAKE_LOG: fakeLog,
};
const ADDON = `/api/v5/addons/addon/${encodeURIComponent(GUID)}`;

function amo({ versionExists = false, policy = 'old text' } = {}) {
  return (r) => {
    const auth = (r.headers.authorization || '').match(/^JWT (.+)$/);
    if (!auth) return { status: 401, body: { detail: 'Authentication credentials were not provided.' } };
    const [h, p, s] = auth[1].split('.');
    const expected = createHmac('sha256', firefoxEnv.AMO_API_SECRET).update(`${h}.${p}`).digest('base64url');
    const claims = decode(p);
    if (s !== expected || claims.iss !== firefoxEnv.AMO_API_KEY || claims.exp - claims.iat > 300 || !claims.jti) {
      return { status: 401, body: { detail: 'bad JWT' } };
    }
    if (r.method === 'GET' && r.url === `${ADDON}/versions/v${VERSION}/`) {
      return versionExists ? { status: 200, body: { version: VERSION, file: { status: 'unreviewed' } } } : { status: 404, body: { detail: 'Not found.' } };
    }
    if (r.method === 'GET' && r.url === `${ADDON}/versions/?filter=all_without_unlisted&page_size=5`) {
      return { status: 200, body: { count: 2, results: [{ version: '1.1.1', file: { status: 'unreviewed' } }, { version: '1.1.0', file: { status: 'disabled' } }] } };
    }
    if (r.method === 'GET' && r.url === `${ADDON}/eula_policy/?show_source=true&lang=en-US`) {
      return { status: 200, body: { eula: null, privacy_policy: policy } };
    }
    if (r.method === 'PATCH' && r.url === `${ADDON}/eula_policy/`) return { status: 200, body: JSON.parse(r.body) };
    return { status: 404, body: { detail: `unexpected ${r.method} ${r.url}` } };
  };
}

console.log('Firefox Add-ons (publish-firefox.mjs)');

await step('new version: web-ext sign (listed, Firefox only, release notes), then the privacy policy is updated', async () => {
  handler = amo();
  const { code, out } = await run('publish-firefox.mjs', [sourceDir], { ...firefoxEnv, AMO_APPROVAL_NOTES: 'No test account: see the video.' });
  assert.equal(code, 0, out);
  const log = JSON.parse(readFileSync(fakeLog, 'utf8'));
  assert.deepEqual(log.args.slice(0, 3), ['sign', '--channel=listed', '--approval-timeout=0']);
  assert.ok(log.args.includes(`--source-dir=${sourceDir}`));
  assert.ok(!log.args.some((a) => a.includes('shh-secret') || a.includes('user:1:2')), 'credentials not on the command line');
  assert.equal(log.key, 'user:1:2');
  assert.equal(log.secretSet, true);
  assert.deepEqual(log.metadata.version.compatibility, ['firefox'], 'never claims Firefox for Android');
  assert.match(log.metadata.version.release_notes['en-US'], /^• On an item page/);
  assert.equal(log.metadata.version.approval_notes, 'No test account: see the video.');
  const patch = requests.find((r) => r.method === 'PATCH');
  assert.deepEqual(JSON.parse(patch.body), { privacy_policy: { 'en-US': PRIVACY } });
  assert.match(out, /submitted for review/);
  assert.match(out, /privacy policy updated/);
});

await step('version already on AMO and policy unchanged: no upload, no edit', async () => {
  handler = amo({ versionExists: true, policy: { 'en-US': `${PRIVACY}\r\n` } });
  writeFileSync(fakeLog, '');
  const { code, out } = await run('publish-firefox.mjs', [sourceDir], firefoxEnv);
  assert.equal(code, 0, out);
  assert.equal(readFileSync(fakeLog, 'utf8'), '', 'web-ext not run');
  assert.ok(!requests.some((r) => r.method === 'PATCH'));
  assert.match(out, /already there \(unreviewed\)\. Upload skipped\./);
  assert.match(out, /privacy policy already matches/);
});

await step('web-ext fails: the job fails, the privacy policy is left alone', async () => {
  handler = amo();
  const { code, out } = await run('publish-firefox.mjs', [sourceDir], { ...firefoxEnv, FAKE_EXIT: '1' });
  assert.equal(code, 1);
  assert.match(out, /web-ext sign failed/);
  assert.ok(!requests.some((r) => r.method === 'PATCH'));
});

await step('wrong credentials: clear message', async () => {
  handler = amo();
  const { code, out } = await run('publish-firefox.mjs', [sourceDir], { ...firefoxEnv, AMO_API_SECRET: 'wrong' });
  assert.equal(code, 1);
  assert.match(out, /HTTP 401.*Check AMO_API_KEY and AMO_API_SECRET/);
});

await step('--check: signs in, lists versions, compares the privacy policy, changes nothing', async () => {
  handler = amo();
  writeFileSync(fakeLog, '');
  const { code, out } = await run('publish-firefox.mjs', ['--check'], firefoxEnv);
  assert.equal(code, 0, out);
  assert.match(out, /credentials work\. Listed versions, newest first: 1\.1\.1 \(unreviewed\), 1\.1\.0 \(disabled\)\./);
  assert.match(out, /privacy policy differs from PRIVACY\.md; the next release updates it/);
  assert.equal(readFileSync(fakeLog, 'utf8'), '', 'web-ext not run');
  assert.deepEqual(requests.map((r) => r.method), ['GET', 'GET']);
});

await step('--check with wrong credentials: clear message', async () => {
  handler = amo();
  const { code, out } = await run('publish-firefox.mjs', ['--check'], { ...firefoxEnv, AMO_API_KEY: 'user:9:9' });
  assert.equal(code, 1);
  assert.match(out, /HTTP 401.*Check AMO_API_KEY and AMO_API_SECRET/);
});

await step('a manifest that declares Firefox for Android is refused', async () => {
  const androidDir = path.join(tmp, 'firefox-android');
  mkdirSync(androidDir);
  const m = structuredClone(manifest);
  m.browser_specific_settings.gecko_android = {};
  writeFileSync(path.join(androidDir, 'manifest.json'), JSON.stringify(m));
  handler = amo();
  const { code, out } = await run('publish-firefox.mjs', [androidDir], firefoxEnv);
  assert.equal(code, 1);
  assert.match(out, /declares Firefox for Android/);
  assert.equal(requests.length, 0);
});

await step('privacy text for AMO: no Markdown, the storage table as a list', async () => {
  assert.doesNotMatch(PRIVACY, /\*\*|`|^#|^\|/m);
  assert.match(PRIVACY, /^- vintedRelist\.history: Times of your relists.*Kept for: 24 hours\.$/m);
  assert.match(PRIVACY, /vinted\.\[country\]/);
  assert.match(PRIVACY, /https:\/\/github\.com\/timbmg\/relist-button-for-vinted\/issues/);
});

server.close();
rmSync(tmp, { recursive: true, force: true });
if (failures) {
  console.log(`\n${failures} failing`);
  process.exit(1);
}
console.log('\nall passed');
