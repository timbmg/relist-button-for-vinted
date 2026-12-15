// Firefox smoke test: runs the extension in a real (headless) Firefox through
// web-ext, against the mock served from localhost. A copy of the extension is
// made whose manifest matches http://localhost/* instead of the Vinted sites;
// a small driver script in the mock page clicks through one relist.
//
// Usage: npm run test:firefox   (FIREFOX=/path/to/firefox to pick the binary)
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMock, CSRF_TOKEN, NEW_ITEM_ID, USER_ID } from './mock-vinted.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const firefox =
  process.env.FIREFOX ||
  ['/Applications/Firefox.app/Contents/MacOS/firefox', '/usr/bin/firefox'].find((p) => existsSync(p));
if (!firefox) {
  console.log('Firefox not found; set FIREFOX=/path/to/firefox');
  process.exit(1);
}

const JPEG = await readFile(path.join(root, 'test/fixtures/photo.jpg'));

const DRIVER = `<script>
(async () => {
  const report = (o) => fetch('/__report', { method: 'POST', body: JSON.stringify(o) });
  const wait = async (fn, ms = 20000) => {
    const t0 = Date.now();
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() - t0 > ms) throw new Error('timeout waiting for ' + fn);
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  try {
    if (location.pathname === '/items/${NEW_ITEM_ID}') {
      await report({ stage: 'arrived' });
      location.assign('/member/${USER_ID}-me');
      return;
    }
    if (location.pathname.startsWith('/member/')) {
      const inCard = (id) => {
        const host = document.querySelector('[data-testid="product-item-id-' + id + '--footer"] vinted-relist-button');
        return host && host.shadowRoot && host.shadowRoot.querySelector('.btn');
      };
      const btn = await wait(() => inCard(2001));
      await new Promise((r) => setTimeout(r, 500));
      return report({
        stage: 'closet',
        count: document.querySelectorAll('vinted-relist-button').length,
        soldHasButton: !!inCard(131),
        border: getComputedStyle(btn).borderTopColor,
        label: btn.textContent.trim(),
        relistedLabel: inCard(111).textContent.trim(),
      });
    }
    if (!location.pathname.startsWith('/items/111')) return;
    const pageButton = await wait(() => {
      const h = document.querySelector('vinted-relist-button');
      return h && h.shadowRoot && h.shadowRoot.querySelector('.btn');
    });
    const rootEl = document.querySelector('vinted-relist').shadowRoot;
    pageButton.click();
    await wait(() => rootEl.querySelector('.item-title').textContent.includes('Schwarzes'));
    const go = rootEl.querySelector('.btn.primary');
    await wait(() => !go.disabled);
    await report({
      stage: 'dialog',
      sub: rootEl.querySelector('.item-sub').textContent,
      price: rootEl.querySelector('.price').value,
      buttonBorder: getComputedStyle(pageButton).borderTopColor,
      buttonAfter: document.querySelector('vinted-relist-button').previousElementSibling.dataset.testid,
    });
    go.click();
  } catch (e) {
    report({ stage: 'error', message: String(e && e.stack || e) });
  }
})();
</script>`;

const server = http.createServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://localhost:${server.address().port}`;
const mock = createMock({ pageOrigin: origin, imageBase: origin, assetBase: origin, jpeg: JPEG, extraHead: DRIVER });

const reports = [];
let onReport = () => {};
server.on('request', (req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks);
    if (req.url === '/__report') {
      reports.push(JSON.parse(body.toString('utf8')));
      onReport();
      res.end('ok');
      return;
    }
    const out = mock.handle({ method: req.method, url: origin + req.url, headers: req.headers, body });
    res.writeHead(out.status, out.headers);
    res.end(out.body);
  });
});

// Extension copy that runs on localhost.
const extDir = await mkdtemp(path.join(tmpdir(), 'vinted-relist-ff-'));
await cp(path.join(root, 'src'), path.join(extDir, 'src'), { recursive: true });
await cp(path.join(root, 'icons'), path.join(extDir, 'icons'), { recursive: true });
await cp(path.join(root, '_locales'), path.join(extDir, '_locales'), { recursive: true });
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
manifest.content_scripts[0].matches = ['http://localhost/*'];
await writeFile(path.join(extDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

const webExt = path.join(root, 'node_modules', '.bin', 'web-ext');
const child = spawn(
  webExt,
  ['run', '--source-dir', extDir, '--firefox', firefox, '--start-url', `${origin}/items/111-schwarzes-t-shirt`,
    '--no-reload', '--no-input', '--arg=--headless'],
  { env: { ...process.env, MOZ_HEADLESS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] }
);
let webExtLog = '';
child.stdout.on('data', (d) => (webExtLog += d));
child.stderr.on('data', (d) => (webExtLog += d));

let failed = false;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out after 120s')), 120000);
    onReport = () => {
      const last = reports[reports.length - 1];
      if (last.stage === 'closet' || last.stage === 'error') {
        clearTimeout(timer);
        resolve();
      }
    };
    child.on('exit', (code) => reject(new Error(`web-ext exited early (${code})`)));
  });

  console.log('Firefox (headless) + extension, mocked Vinted on localhost');
  const errorReport = reports.find((r) => r.stage === 'error');
  assert.equal(errorReport, undefined, errorReport && errorReport.message);
  const dialog = reports.find((r) => r.stage === 'dialog');
  assert.ok(dialog, 'dialog was shown');
  assert.match(dialog.sub, /3 Fotos · 12,00\s€/);
  assert.equal(dialog.price, '12');
  assert.equal(dialog.buttonBorder, 'rgb(0, 119, 130)', 'looks like the Vinted buttons next to it');
  assert.equal(dialog.buttonAfter, 'item-edit-button', "sits in Vinted's own button stack");
  console.log('  ✓ button (in the owner buttons) and dialog render, styles applied');

  const kinds = mock.calls.map((c) => c.kind).filter((k) => !['image', 'load', 'closet'].includes(k));
  assert.deepEqual(kinds, ['me', 'photo-401', 'refresh', 'photo', 'photo', 'photo', 'create', 'delete']);
  const create = mock.calls.find((c) => c.kind === 'create');
  assert.equal(create.headers['x-csrf-token'], CSRF_TOKEN);
  assert.equal(create.headers['x-upload-form'], 'true');
  assert.equal(create.payload.item.title, 'Schwarzes T-Shirt');
  assert.deepEqual(create.payload.item.color_ids, [1, 12]);
  for (const p of mock.calls.filter((c) => c.kind === 'photo')) {
    assert.equal(p.part.type, 'item');
    assert.equal(p.part.tempUuid, create.payload.upload_session_id);
    assert.ok(p.part.isJpeg);
    assert.equal(p.part.sameAsSource, false, 're-encoded through canvas, not the fallback');
  }
  console.log('  ✓ status looked up, photos uploaded, listing created, original deleted (same requests as Chromium)');
  assert.ok(reports.some((r) => r.stage === 'arrived'));
  console.log('  ✓ navigated to the new listing');

  const closet = reports.find((r) => r.stage === 'closet');
  assert.ok(closet, 'profile page checked');
  assert.equal(closet.count, 18, 'buttons on the 18 relistable cards of the first 20');
  assert.equal(closet.soldHasButton, false);
  assert.equal(closet.border, 'rgb(0, 119, 130)', 'card button looks like the bump button');
  assert.equal(closet.label, 'Neu einstellen');
  assert.equal(closet.relistedLabel, '✓ Neu eingestellt', 'the item relisted before is marked');
  assert.equal(mock.calls.filter((c) => c.kind === 'closet').length, 2, 'one when the item dialog opened, one for the profile');
  console.log('  ✓ profile page: buttons on relistable items only, one wardrobe request for it');
  console.log('\nall passed');
} catch (err) {
  failed = true;
  console.log(`  ✗ ${err.message}`);
  console.log('reports:', JSON.stringify(reports, null, 2));
  console.log('calls:', mock.calls.map((c) => `${c.method} ${c.path} ${c.kind}`).join('\n'));
  console.log('web-ext log (tail):\n' + webExtLog.split('\n').slice(-25).join('\n'));
} finally {
  child.kill('SIGINT');
  await new Promise((r) => setTimeout(r, 1500));
  if (child.exitCode === null) child.kill('SIGKILL');
  server.close();
  await rm(extDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
