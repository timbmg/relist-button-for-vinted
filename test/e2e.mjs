// End-to-end test: loads the unpacked extension into Chromium and points
// www.vinted.de (plus its image and asset CDNs) at the mock in mock-vinted.mjs.
// Nothing reaches the real Vinted. Usage: npm test   (HEADED=1 to watch;
// EXT_DIR=dist/chrome to test the built store package instead of the source)
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMock, CSRF_TOKEN, NEW_ITEM_ID, USER_ID } from './mock-vinted.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extDir = process.env.EXT_DIR ? path.resolve(process.env.EXT_DIR) : root;
const ORIGIN = 'https://www.vinted.de';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const userDataDir = await mkdtemp(path.join(tmpdir(), 'vinted-relist-e2e-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium',
  headless: !process.env.HEADED,
  locale: 'de-DE',
  viewport: { width: 1280, height: 860 },
  args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
});

let failures = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures++;
    console.log(`  ✗ ${name}\n    ${String(err && err.stack ? err.stack : err).split('\n').slice(0, 6).join('\n    ')}`);
  }
}

try {
  const jpeg = await readFile(path.join(root, 'test/fixtures/photo.jpg'));

  const mock = createMock({
    pageOrigin: ORIGIN,
    imageBase: 'https://images1.vinted.net',
    assetBase: 'https://marketplace-web-assets.vinted.com',
    jpeg,
  });
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (!/^https:\/\/([^/]+\.)?vinted\.(de|net|com)\//.test(url)) return route.abort();
    const res = mock.handle({ method: req.method(), url, headers: await req.allHeaders(), body: req.postDataBuffer() });
    if (res.delayMs) await new Promise((r) => setTimeout(r, res.delayMs));
    await route.fulfill({ status: res.status, headers: res.headers, body: res.body });
  });

  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
  });
  const itemButton = page.locator('vinted-relist-button[data-context="item"] .btn');
  const dialog = page.locator('vinted-relist .dialog');
  const status = page.locator('vinted-relist .status');
  const hint = page.locator('vinted-relist .hint');
  const goButton = page.locator('vinted-relist .btn.primary');
  const cancelButton = page.locator('vinted-relist .btn.secondary');
  const callsOf = (kind, from = 0) => mock.calls.slice(from).filter((c) => c.kind === kind);
  const kindsSince = (from) => mock.calls.slice(from).map((c) => c.kind).filter((k) => !['image', 'load'].includes(k));

  // The extension waits a minute between relists; tests that relist start from a clean slate.
  const resetPacing = (p = page) =>
    p.evaluate(() => {
      localStorage.removeItem('vintedRelist.history');
      localStorage.removeItem('vintedRelist.pausedUntil');
      localStorage.removeItem('vintedRelist.unclear');
    });
  const focused = () =>
    page.evaluate(() => {
      const a = document.activeElement;
      const inner = a && a.shadowRoot && a.shadowRoot.activeElement;
      return inner ? `${a.localName} .${inner.className}` : a.localName;
    });
  const setHistory = (agoMs) =>
    page.evaluate((ago) => localStorage.setItem('vintedRelist.history', JSON.stringify([Date.now() - ago])), agoMs);
  async function openDialogOn(pagePath, title, { reset = true } = {}) {
    await page.goto(`${ORIGIN}${pagePath}`);
    if (reset) await resetPacing();
    await itemButton.waitFor({ state: 'visible', timeout: 4000 });
    await itemButton.click();
    await page.locator('vinted-relist .item-title').filter({ hasText: title }).waitFor();
  }

  console.log(`Chromium + unpacked extension (${path.relative(root, extDir) || 'source'}), mocked vinted.de`);

  // --- Item pages ------------------------------------------------------------

  await step("other sellers' items: no button and no API request", async () => {
    await page.goto(`${ORIGIN}/items/222-fremder-artikel`);
    await page.waitForFunction(() => document.querySelector('vinted-relist'));
    await page.waitForTimeout(1500);
    assert.equal(await itemButton.isVisible(), false);
    assert.deepEqual(mock.calls.filter((c) => c.path.startsWith('/api/')), []);
  });

  await step('no button on non-item pages', async () => {
    await page.goto(`${ORIGIN}/items/new`);
    await page.waitForTimeout(900);
    assert.equal(await itemButton.isVisible(), false);
    assert.ok(!callsOf('load').some((c) => c.id === 'new'));
  });

  await step('button appears after in-app (SPA) navigation to your own item, without any request', async () => {
    await page.goto(`${ORIGIN}/`);
    const before = mock.calls.length;
    await page.evaluate(() => {
      history.pushState({}, '', '/items/111-schwarzes-t-shirt');
      // the app renders the new page a moment later
      setTimeout(() => {
        const b = document.createElement('button');
        b.dataset.testid = 'item-bump-button';
        document.body.append(b);
      }, 900);
    });
    await itemButton.waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await itemButton.innerText(), /Neu einstellen/);
    assert.deepEqual(mock.calls.slice(before).filter((c) => c.path.startsWith('/api/')), [], 'nothing requested before a click');
  });

  // Back or Forward inside Vinted's app: the browser changes the URL at once,
  // the app draws the page for it a moment later.
  const backTo = (pagePath) =>
    page.evaluate((p) => {
      history.pushState({}, '', p);
      dispatchEvent(new PopStateEvent('popstate'));
    }, pagePath);
  const pageNowShows = (pagePath) =>
    page.evaluate((p) => {
      document.querySelector('link[rel="canonical"]').href = `${location.origin}${p}`;
    }, pagePath);
  const apiCallsSince = (from) => mock.calls.slice(from).filter((c) => c.path.startsWith('/api/'));

  await step("Back to someone else's item while your item is still on screen: no button for it, no request", async () => {
    await page.goto(`${ORIGIN}/items/111-schwarzes-t-shirt`);
    await itemButton.waitFor({ state: 'visible', timeout: 4000 });
    const before = mock.calls.length;
    await backTo('/items/222-fremder-artikel');
    await page.waitForTimeout(1000);
    assert.equal(await page.locator('vinted-relist-button').count(), 0, "your item's owner buttons don't count for the new URL");
    // The app draws the other item: its own buttons replace the owner buttons in the same box.
    await pageNowShows('/items/222-fremder-artikel');
    await page.evaluate(() => {
      document.querySelector('.v-actions').replaceChildren(Object.assign(document.createElement('button'), { textContent: 'Kaufen' }));
    });
    await page.waitForTimeout(1000);
    assert.equal(await page.locator('vinted-relist-button').count(), 0);
    assert.deepEqual(apiCallsSince(before), []);
  });

  await step('the button goes when the owner buttons go, and comes back with them', async () => {
    await page.goto(`${ORIGIN}/items/111-schwarzes-t-shirt`);
    await itemButton.waitFor({ state: 'visible', timeout: 4000 });
    const owners = await page.evaluate(() => {
      const box = document.querySelector('.v-actions');
      window.__owners = [...box.querySelectorAll('[data-testid^="item-"]')];
      for (const b of window.__owners) b.remove();
      return window.__owners.length;
    });
    assert.equal(owners, 4);
    await itemButton.waitFor({ state: 'detached', timeout: 2000 });
    await page.evaluate(() => document.querySelector('.v-actions').prepend(...window.__owners));
    await itemButton.waitFor({ state: 'visible', timeout: 2000 });
    assert.equal(await page.locator('vinted-relist-button').count(), 1);
  });

  await step('Back to another of your items that reuses the same owner buttons: the button follows once the page has changed', async () => {
    await page.goto(`${ORIGIN}/items/111-schwarzes-t-shirt`);
    await itemButton.waitFor({ state: 'visible', timeout: 4000 });
    const before = mock.calls.length;
    await backTo('/items/333-fail');
    await page.waitForTimeout(1000);
    assert.equal(await page.locator('vinted-relist-button').count(), 0, 'not while the page still shows item 111');
    await pageNowShows('/items/333-fail');
    await page.waitForSelector('vinted-relist-button[data-item-id="333"]', { timeout: 2000 });
    assert.equal(await page.locator('vinted-relist-button').count(), 1);
    assert.deepEqual(apiCallsSince(before), []);
  });

  await step('no button on the edit page (it would only get in the way of the form)', async () => {
    await page.goto(`${ORIGIN}/items/111/edit`);
    await page.waitForTimeout(900);
    assert.equal(await itemButton.count(), 0);
  });

  await step("your item page: the button sits in Vinted's own button stack and looks like its neighbours", async () => {
    await page.goto(`${ORIGIN}/items/111-schwarzes-t-shirt`);
    await resetPacing();
    await itemButton.waitFor({ state: 'visible', timeout: 4000 });
    const look = await page.evaluate(() => {
      const host = document.querySelector('vinted-relist-button');
      const btn = host.shadowRoot.querySelector('.btn');
      const edit = document.querySelector('[data-testid="item-edit-button"]');
      const c = getComputedStyle(btn);
      const e = getComputedStyle(edit);
      return {
        after: host.previousElementSibling.dataset.testid,
        sameWidth: Math.abs(btn.getBoundingClientRect().width - edit.getBoundingClientRect().width) < 1,
        border: c.borderTopColor === e.borderTopColor,
        height: c.height === e.height,
        radius: c.borderRadius === e.borderRadius,
        font: c.fontSize === e.fontSize && c.fontFamily === e.fontFamily,
        background: c.backgroundColor,
        floating: ['fixed', 'absolute'].includes(getComputedStyle(host).position),
      };
    });
    assert.deepEqual(look, { after: 'item-edit-button', sameWidth: true, border: true, height: true, radius: true, font: true, background: 'rgba(0, 0, 0, 0)', floating: false });
  });

  await step('dialog shows the item (German UI)', async () => {
    await itemButton.click();
    await page.locator('vinted-relist .item-title').filter({ hasText: 'Schwarzes T-Shirt' }).waitFor();
    assert.match(await page.locator('vinted-relist .item-sub').innerText(), /3 Fotos · 12,00\s€/);
    assert.equal(await page.locator('vinted-relist .price').inputValue(), '12');
    assert.equal(await page.locator('vinted-relist input[value="delete"]').isChecked(), true);
    assert.equal(await goButton.isEnabled(), true);
    assert.equal(await goButton.innerText(), 'Jetzt neu einstellen');
    assert.equal(await hint.isVisible(), false, 'no pacing hint on the first relist');
    if (process.env.SCREENSHOT) await dialog.screenshot({ path: process.env.SCREENSHOT });
  });

  const before111 = mock.calls.length;
  await step('relist (delete original): photos, create, delete, then opens the new listing', async () => {
    await goButton.click();
    await page.waitForURL(`${ORIGIN}/items/${NEW_ITEM_ID}`, { timeout: 20000 });

    assert.deepEqual(kindsSince(before111), ['photo-401', 'refresh', 'photo', 'photo', 'photo', 'create', 'delete']);

    const photos = callsOf('photo', before111);
    const create = callsOf('create', before111)[0];
    const uuid = create.payload.upload_session_id;
    assert.match(uuid, UUID_RE);
    for (const [i, p] of photos.entries()) {
      assert.equal(p.part.type, 'item');
      assert.equal(p.part.tempUuid, uuid, 'photos share the upload session id');
      assert.equal(p.part.filename, `photo-${i + 1}.jpg`);
      assert.equal(p.part.contentType, 'image/jpeg');
      assert.ok(p.part.isJpeg, 'uploaded bytes are a JPEG');
      assert.equal(p.part.sameAsSource, false, 're-encoded through canvas, not the fallback');
      assert.equal(p.headers['x-csrf-token'], CSRF_TOKEN, 'CSRF token read from the bundle');
      assert.equal(p.headers.locale, 'de-DE');
    }
    assert.equal(create.headers['x-csrf-token'], CSRF_TOKEN);
    assert.equal(create.headers['x-upload-form'], 'true');
    assert.match(create.headers['content-type'], /^application\/json/);
    assert.deepEqual(create.payload, {
      item: {
        currency: 'EUR',
        temp_uuid: uuid,
        title: 'Schwarzes T-Shirt',
        description: 'Kaum getragen.\nGröße M.',
        brand_id: 363909,
        brand: 'Manstore',
        catalog_id: 77,
        isbn: null,
        imei: null,
        price: '12.0',
        package_size_id: 1,
        shipment_prices: { domestic: null },
        color_ids: [1, 12],
        assigned_photos: photos.map((p) => ({ id: p.id, orientation: 0 })),
        measurement_length: null,
        measurement_width: null,
        item_attributes: [
          { code: 'condition', ids: [6] },
          { code: 'size', ids: [207] },
        ],
        manufacturer: null,
        manufacturer_labelling: null,
      },
      push_up: false,
      parcel: null,
      upload_session_id: uuid,
    });
    const del = callsOf('delete', before111)[0];
    assert.equal(del.id, '111');
    assert.equal(del.headers['x-csrf-token'], CSRF_TOKEN);
    assert.equal(callsOf('load', before111).length, 0, 'relist reuses the data the dialog loaded');

    // pacing: the writes are spread out, not fired back to back
    const writes = mock.calls.slice(before111).filter((c) => ['photo', 'create', 'delete'].includes(c.kind));
    for (let i = 1; i < writes.length; i++) {
      assert.ok(writes[i].at - writes[i - 1].at >= 550, `${writes[i].kind} came ${writes[i].at - writes[i - 1].at} ms after ${writes[i - 1].kind}`);
    }
    const history = await page.evaluate(() => JSON.parse(localStorage.getItem('vintedRelist.history')));
    assert.equal(history.length, 1);
  });

  await step('right after a relist, the next one waits for the one-minute break', async () => {
    await openDialogOn('/items/333-fail', 'FAIL', { reset: false });
    assert.equal(await goButton.isDisabled(), true);
    assert.match(await goButton.innerText(), /^Noch \d+ s$/);
    assert.match(await hint.innerText(), /eine Minute Pause/);
    // pretend the last relist was 61 seconds ago: the countdown ends
    await page.evaluate(() => localStorage.setItem('vintedRelist.history', JSON.stringify([Date.now() - 61000])));
    await page.waitForFunction(
      () => !document.querySelector('vinted-relist').shadowRoot.querySelector('.btn.primary').disabled,
      null,
      { timeout: 3000 }
    );
    assert.equal(await goButton.innerText(), 'Jetzt neu einstellen');
    assert.equal(await hint.isVisible(), false);
  });

  const before333 = mock.calls.length;
  await step('a rejected create shows the reason and leaves the original alone', async () => {
    await goButton.click();
    await page.locator('vinted-relist .status.error').waitFor({ timeout: 10000 });
    const text = await status.innerText();
    assert.match(text, /Das neue Angebot konnte nicht erstellt werden: Der Preis ist zu niedrig/);
    assert.equal(await goButton.innerText(), 'Erneut versuchen');
    assert.equal(await goButton.isEnabled(), true, 'no break after a failed attempt');
    assert.equal(callsOf('delete', before333).length, 0);
    assert.equal(callsOf('hide', before333).length, 0);
  });

  await step('Escape closes the dialog', async () => {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 2000 });
  });

  await step('invalid price is refused before anything is uploaded', async () => {
    const before = mock.calls.length;
    await itemButton.click();
    await page.locator('vinted-relist .item-title').filter({ hasText: 'FAIL' }).waitFor();
    await page.locator('vinted-relist .price').fill('abc');
    await goButton.click();
    await page.locator('vinted-relist .status.error').filter({ hasText: 'gültigen Preis' }).waitFor({ timeout: 3000 });
    assert.equal(callsOf('photo', before).length, 0);
    await page.keyboard.press('Escape');
  });

  const before444 = mock.calls.length;
  await step('changed price, model and parcel are sent; failed hide is reported as a warning', async () => {
    await openDialogOn('/items/444-handy', 'Handy');
    assert.equal(await page.locator('vinted-relist .price').inputValue(), '12,5', 'German decimal comma');
    await page.locator('vinted-relist .price').fill('9,50');
    await page.locator('vinted-relist input[value="hide"]').check();
    await goButton.click();
    await page.locator('vinted-relist .status.warning').waitFor({ timeout: 10000 });
    assert.match(
      await status.innerText(),
      /Das neue Angebot ist online, aber das alte konnte nicht verborgen werden: Interner Fehler/
    );
    const link = page.locator('vinted-relist .status a');
    assert.equal(await link.getAttribute('href'), `/items/${NEW_ITEM_ID}`);
    const create = callsOf('create', before444)[0];
    assert.equal(create.payload.item.price, '9.50');
    assert.deepEqual(create.payload.item.model, { metadata: { collection_id: 2 }, suggestion: 'Mein Modell' });
    assert.deepEqual(create.payload.parcel, { dimensions: { height: 10, length: 20, width: 30 }, weight: 1.5 });
    const hide = callsOf('hide', before444)[0];
    assert.equal(hide.id, '444');
    assert.deepEqual(hide.payload, { is_hidden: true });
    assert.equal(callsOf('delete', before444).length, 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('vintedRelist.afterRelist')), 'hide');
    assert.equal(page.url(), `${ORIGIN}/items/444-handy`, 'stays on the page so the warning can be read');
  });

  await step('"Erneut verbergen" retries only the hide step, then opens the new listing', async () => {
    assert.equal(await goButton.innerText(), 'Erneut verbergen');
    const before = mock.calls.length;
    await goButton.click();
    await page.waitForURL(`${ORIGIN}/items/${NEW_ITEM_ID}`, { timeout: 10000 });
    assert.deepEqual(kindsSince(before), ['hide']);
  });

  await step('reopening a relisted original warns that another copy would be made', async () => {
    await openDialogOn('/items/444-handy', 'Handy');
    await page.locator('vinted-relist .status.warning').waitFor({ timeout: 4000 });
    assert.match(await status.innerText(), /schon neu eingestellt/);
    assert.equal(await page.locator('vinted-relist .status a').getAttribute('href'), `/items/${NEW_ITEM_ID}`);
    assert.equal(await goButton.innerText(), 'Jetzt neu einstellen');
    assert.equal(await goButton.isVisible(), true);
    assert.equal(await cancelButton.innerText(), 'Abbrechen', 'label reset after "Schließen"');
    assert.equal(await page.locator('vinted-relist input[value="hide"]').isChecked(), true, 'remembered choice');
    await page.keyboard.press('Escape');
  });

  await step('Tab stays inside the dialog', async () => {
    await openDialogOn('/items/111-schwarzes-t-shirt', 'Schwarzes');
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press(i % 3 ? 'Tab' : 'Shift+Tab');
      const inside = await page.evaluate(() => {
        const root = document.querySelector('vinted-relist').shadowRoot;
        return !!root.activeElement && root.querySelector('.dialog').contains(root.activeElement);
      });
      assert.ok(inside, `focus left the dialog after ${i + 1} key presses`);
    }
    await page.keyboard.press('Escape');
  });

  await step('sold or reserved item page: refused before anything is copied, after one wardrobe page', async () => {
    for (const [id, title] of [[141, 'RESERVIERT'], [131, 'VERKAUFT']]) {
      const before = mock.calls.length;
      await openDialogOn(`/items/${id}-artikel`, title);
      assert.equal(await page.locator('vinted-relist .status.error').innerText(), 'Verkaufte oder reservierte Artikel können nicht neu eingestellt werden.');
      assert.equal(await goButton.isDisabled(), true);
      assert.deepEqual(kindsSince(before), ['me', 'closet']);
      assert.equal(callsOf('closet', before)[0].query, '?page=1&per_page=96&order=relevance');
      assert.equal(callsOf('closet', before)[0].user, String(USER_ID));
      await page.keyboard.press('Escape');
    }
  });

  await step('item page of an item missing from your wardrobe: refused after the last page', async () => {
    const before = mock.calls.length;
    await openDialogOn('/items/999-artikel', 'UNBEKANNT');
    assert.equal(await page.locator('vinted-relist .status.error').innerText(), 'Es konnte nicht geprüft werden, ob der Artikel verkauft oder reserviert ist.');
    assert.equal(await goButton.isDisabled(), true);
    const pages = callsOf('closet', before);
    assert.deepEqual(pages.map((c) => c.query), ['?page=1&per_page=96&order=relevance', '?page=2&per_page=96&order=relevance']);
    assert.ok(pages[1].at - pages[0].at >= 900, 'pages are spaced out');
    await page.keyboard.press('Escape');
  });

  await step('a quick second Enter or a held Enter does not start a relist; focus returns to the button', async () => {
    await page.goto(`${ORIGIN}/items/333-fail`);
    await resetPacing();
    await itemButton.waitFor({ state: 'visible', timeout: 4000 });
    const before = mock.calls.length;
    const title = page.locator('vinted-relist .item-title').filter({ hasText: 'FAIL' });
    await itemButton.focus();
    await page.keyboard.down('Enter'); // opens the dialog, and the key stays down
    await title.waitFor();
    await page.waitForTimeout(900);
    await page.keyboard.down('Enter'); // the held key repeats
    await page.keyboard.up('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await focused(), 'vinted-relist-button .btn', 'focus is back on the button');
    await page.keyboard.press('Enter'); // opens the dialog again
    await title.waitFor();
    await page.keyboard.press('Enter'); // a second press, right away
    await page.waitForTimeout(400);
    assert.deepEqual(kindsSince(before), ['me', 'closet', 'closet'], 'nothing was uploaded or created, only the status looked up per opening');
    assert.equal(await goButton.innerText(), 'Jetzt neu einstellen');
    await page.keyboard.press('Escape');
  });

  await step('relisted meanwhile (e.g. in another tab): the first click only warns', async () => {
    await openDialogOn('/items/333-fail', 'FAIL');
    await page.evaluate(() =>
      localStorage.setItem('vintedRelist.relisted', JSON.stringify({ 333: { newId: 4242, at: Date.now() } }))
    );
    const before = mock.calls.length;
    await goButton.click();
    await page.locator('vinted-relist .status.warning').waitFor({ timeout: 4000 });
    assert.match(await status.innerText(), /schon neu eingestellt/);
    assert.deepEqual(kindsSince(before), []);
    await goButton.click();
    await page.locator('vinted-relist .status.error').waitFor({ timeout: 10000 });
    assert.deepEqual(kindsSince(before), ['photo', 'create']);
    await page.evaluate(() => localStorage.removeItem('vintedRelist.relisted'));
    await page.keyboard.press('Escape');
  });

  const before555 = mock.calls.length;
  await step('create times out but the listing exists: it is found by its photos and the flow continues', async () => {
    await openDialogOn('/items/555-gateway', 'GATEWAY');
    await page.locator('vinted-relist input[value="delete"]').check();
    await goButton.click();
    await page.locator('vinted-relist .status').filter({ hasText: 'wird erstellt' }).waitFor({ timeout: 5000 });
    const running = await page.evaluate(() => JSON.parse(localStorage.getItem('vintedRelist.history')));
    assert.equal(running.length, 1, 'a running relist already counts, so other tabs wait');
    // the button is ignored while a relist runs
    await page.evaluate(() => document.querySelector('vinted-relist-button').shadowRoot.querySelector('.btn').click());
    await page.waitForTimeout(200);
    assert.doesNotMatch(await status.innerText(), /geladen/, 'dialog was not reopened mid-run');
    await page.waitForURL(/\/items\/1001$/, { timeout: 15000 });
    // opening looks the item up in the wardrobe; the user id is then known
    assert.deepEqual(kindsSince(before555), ['me', 'closet', 'photo', 'photo', 'create', 'wardrobe', 'delete']);
    assert.equal(callsOf('create', before555).length, 1, 'no second create');
    assert.equal(callsOf('delete', before555)[0].id, '555');
  });

  const before557 = mock.calls.length;
  await step('create times out and the listing shows up a few seconds later: found on a later look', async () => {
    await openDialogOn('/items/557-late', 'LATE');
    await page.locator('vinted-relist input[value="keep"]').check();
    await goButton.click();
    await page.waitForURL(/\/items\/\d+$/, { timeout: 20000 });
    const created = callsOf('create', before557)[0].createdId;
    assert.equal(page.url(), `${ORIGIN}/items/${created}`);
    assert.deepEqual(kindsSince(before557), ['me', 'closet', 'photo', 'create', 'wardrobe', 'wardrobe']);
  });

  const before666 = mock.calls.length;
  await step('create fails with a 502 and nothing shows up: unclear, original untouched, break applies', async () => {
    await openDialogOn('/items/666-lost', 'LOST');
    await page.locator('vinted-relist input[value="delete"]').check();
    await goButton.click();
    await page.locator('vinted-relist .status.error').waitFor({ timeout: 25000 });
    assert.match(await status.innerText(), /konnte nicht erstellt werden: HTTP 502\. Unklar, ob/);
    assert.deepEqual(kindsSince(before666), ['me', 'closet', 'photo', 'create', 'wardrobe', 'wardrobe', 'wardrobe']);
    assert.match(await goButton.innerText(), /^Noch (1:00 min|\d+ s)$/, 'a listing may exist, so the break applies');
    const unclear = await page.evaluate(() => JSON.parse(localStorage.getItem('vintedRelist.unclear')));
    assert.equal(unclear['666'].photoIds.length, 1);
  });

  const retry666 = mock.calls.length;
  await step('"Erneut versuchen" looks for the unclear listing first, then creates it when it is missing', async () => {
    await setHistory(61000);
    await page.locator('vinted-relist .btn.primary:not([disabled])').waitFor({ timeout: 3000 });
    assert.equal(await goButton.innerText(), 'Erneut versuchen');
    await goButton.click();
    await page.waitForURL(`${ORIGIN}/items/${NEW_ITEM_ID}`, { timeout: 15000 });
    assert.deepEqual(kindsSince(retry666), ['wardrobe', 'photo', 'create', 'delete']);
  });

  const before558 = mock.calls.length;
  await step('"Erneut versuchen" finds the listing an unclear create made after all: no second copy', async () => {
    await openDialogOn('/items/558-ghost', 'GHOST');
    await page.locator('vinted-relist input[value="delete"]').check();
    await goButton.click();
    await page.locator('vinted-relist .status.error').waitFor({ timeout: 25000 });
    mock.reveal();
    await setHistory(61000);
    await page.locator('vinted-relist .btn.primary:not([disabled])').waitFor({ timeout: 3000 });
    const retry = mock.calls.length;
    await goButton.click();
    const ghostId = callsOf('create', before558)[0].createdId;
    await page.waitForURL(`${ORIGIN}/items/${ghostId}`, { timeout: 15000 });
    assert.deepEqual(kindsSince(retry), ['wardrobe', 'delete']);
    assert.equal(callsOf('create', before558).length, 1, 'no second create');
    assert.equal(callsOf('delete', retry)[0].id, '558');
  });

  const before1212 = mock.calls.length;
  await step('deleting the original is rate-limited: the retry waits for the pause', async () => {
    await openDialogOn('/items/1212-del', 'DEL429');
    await page.locator('vinted-relist input[value="delete"]').check();
    await goButton.click();
    await page.locator('vinted-relist .status.warning').waitFor({ timeout: 10000 });
    assert.equal(await goButton.isDisabled(), true);
    assert.match(await goButton.innerText(), /^Noch (10:00|9:5\d) min$/);
    await goButton.click({ force: true });
    await page.waitForTimeout(300);
    assert.equal(callsOf('delete', before1212).length, 1, 'no retry during the pause');
    await page.evaluate(() => localStorage.setItem('vintedRelist.pausedUntil', JSON.stringify(Date.now() - 1)));
    await page.locator('vinted-relist .btn.primary:not([disabled])').waitFor({ timeout: 3000 });
    assert.equal(await goButton.innerText(), 'Erneut löschen');
    await goButton.click();
    await page.waitForURL(`${ORIGIN}/items/${NEW_ITEM_ID}`, { timeout: 10000 });
    assert.equal(callsOf('delete', before1212).length, 2);
  });

  const before777 = mock.calls.length;
  await step('Vinted answers 429: stop at once, no extra requests, relisting pauses for 10 minutes', async () => {
    await openDialogOn('/items/777-rate', 'RATE');
    await goButton.click();
    await page.locator('vinted-relist .status.error').waitFor({ timeout: 10000 });
    assert.match(await status.innerText(), /begrenzt gerade die Anfragen \(HTTP 429\)/);
    assert.deepEqual(kindsSince(before777), ['me', 'closet', 'photo', 'create'], 'no lookup or retry after a rate limit');
    assert.equal(await goButton.isDisabled(), true);
    assert.match(await goButton.innerText(), /^Noch (10:00|9:5\d) min$/);
    assert.match(await hint.innerText(), /für ein paar Minuten pausiert/);
    const pausedFor = await page.evaluate(() => JSON.parse(localStorage.getItem('vintedRelist.pausedUntil')) - Date.now());
    assert.ok(pausedFor > 9.5 * 60000 && pausedFor <= 10 * 60000, `paused for ${pausedFor} ms`);
    await page.keyboard.press('Escape');
  });

  await step('the pause also holds for other items and survives a reload', async () => {
    await openDialogOn('/items/333-fail', 'FAIL', { reset: false });
    assert.equal(await goButton.isDisabled(), true);
    assert.match(await hint.innerText(), /pausiert/);
    await page.keyboard.press('Enter'); // implicit submit must not start anything
    await page.waitForTimeout(300);
    assert.equal(await status.isVisible(), false);
    await page.keyboard.press('Escape');
  });

  const before888 = mock.calls.length;
  await step("Vinted's bot check (DataDome 403): explains what to do, no lookup, no pause", async () => {
    await openDialogOn('/items/888-captcha', 'CAPTCHA');
    await goButton.click();
    await page.locator('vinted-relist .status.error').waitFor({ timeout: 10000 });
    assert.match(await status.innerText(), /kein Roboter bist/);
    assert.deepEqual(kindsSince(before888), ['me', 'closet', 'photo', 'create']);
    assert.equal(await goButton.isEnabled(), true);
    assert.equal(await page.evaluate(() => localStorage.getItem('vintedRelist.pausedUntil')), null);
    await page.keyboard.press('Escape');
  });

  await step('after many relists in one day the dialog warns', async () => {
    await openDialogOn('/items/111-schwarzes-t-shirt', 'Schwarzes');
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const now = Date.now();
      localStorage.setItem('vintedRelist.history', JSON.stringify(Array.from({ length: 10 }, (_, i) => now - 2 * 60000 - i * 60000)));
    });
    await itemButton.click();
    await page.locator('vinted-relist .hint.warning').waitFor({ timeout: 3000 });
    assert.match(await hint.innerText(), /in den letzten 24 Stunden 10 Artikel neu eingestellt/);
    assert.equal(await goButton.isEnabled(), true, 'a warning, not a block');
    await page.keyboard.press('Escape');
  });

  await step('canvas that returns noise (resistFingerprinting): original photo bytes are uploaded', async () => {
    const rfpPage = await context.newPage();
    await rfpPage.addInitScript(() => {
      const real = CanvasRenderingContext2D.prototype.getImageData;
      CanvasRenderingContext2D.prototype.getImageData = function (...args) {
        const data = real.apply(this, args);
        for (let i = 0; i < data.data.length; i++) data.data[i] = (Math.random() * 256) | 0;
        return data;
      };
    });
    const before = mock.calls.length;
    await rfpPage.goto(`${ORIGIN}/items/333-fail`);
    await resetPacing(rfpPage);
    const rfpButton = rfpPage.locator('vinted-relist-button .btn');
    await rfpButton.waitFor({ state: 'visible', timeout: 4000 });
    await rfpButton.click();
    await rfpPage.locator('vinted-relist .item-title').filter({ hasText: 'FAIL' }).waitFor();
    await rfpPage.locator('vinted-relist .btn.primary').click();
    await rfpPage.locator('vinted-relist .status.error').waitFor({ timeout: 10000 });
    const photo = callsOf('photo', before)[0];
    assert.equal(photo.part.sameAsSource, true, 'uploaded the original bytes');
    await rfpPage.close();
  });

  // --- Languages -------------------------------------------------------------

  const LANGUAGES = {
    'en-GB': { button: 'Relist', title: 'Relist item', start: 'Relist now', photos3: '3 photos', after: ['Delete it', 'Hide it', 'Keep it'], decimal: '12.5' },
    'de-DE': { button: 'Neu einstellen', title: 'Artikel neu einstellen', start: 'Jetzt neu einstellen', photos3: '3 Fotos', after: ['Löschen', 'Verbergen', 'Behalten'], decimal: '12,5' },
    'fr-FR': { button: 'Remettre en vente', title: "Remettre l'article en vente", start: 'Remettre en vente', photos3: '3 photos', after: ['La supprimer', 'La masquer', 'La garder'], decimal: '12,5' },
    'it-IT': { button: 'Ripubblica', title: "Ripubblica l'articolo", start: 'Ripubblica ora', photos3: '3 foto', after: ['Eliminalo', 'Nascondilo', "Lascialo com'è"], decimal: '12,5' },
    'nl-NL': { button: 'Opnieuw plaatsen', title: 'Artikel opnieuw plaatsen', start: 'Nu opnieuw plaatsen', photos3: "3 foto's", after: ['Verwijderen', 'Verbergen', 'Laten staan'], decimal: '12,5' },
  };
  for (const [locale, t] of Object.entries(LANGUAGES)) {
    await step(`${locale}: button, dialog, number format`, async () => {
      await openDialogOn(`/items/111-schwarzes-t-shirt?locale=${locale}`, 'Schwarzes');
      assert.equal((await itemButton.innerText()).trim(), t.button);
      assert.equal(await page.locator('vinted-relist h2').innerText(), t.title);
      const sub = await page.locator('vinted-relist .item-sub').innerText();
      assert.ok(sub.startsWith(`${t.photos3} · `), sub);
      assert.match(sub, /12[.,]00/);
      assert.deepEqual(await page.locator('vinted-relist .choices span').allInnerTexts(), t.after);
      assert.equal(await goButton.innerText(), t.start);
      await page.keyboard.press('Escape');
      await openDialogOn(`/items/444-handy?locale=${locale}`, 'Handy');
      assert.equal(await page.locator('vinted-relist .price').inputValue(), t.decimal);
      await page.keyboard.press('Escape');
    });
  }

  await step('every language has every text', async () => {
    const src = await readFile(path.join(extDir, 'src/relist.js'), 'utf8');
    const block = src.slice(src.indexOf('const STRINGS = {'), src.indexOf('// Vinted\'s own language setting'));
    const langs = [...block.matchAll(/^ {4}(\w\w): \{$/gm)].map((m) => m[1]);
    assert.deepEqual(langs, ['en', 'de', 'fr', 'it', 'nl']);
    const keysOf = (lang) => {
      const start = block.indexOf(`    ${lang}: {`);
      const end = block.indexOf('\n    },', start);
      return [...block.slice(start, end).matchAll(/^ {6}(\w+):/gm)].map((m) => m[1]).sort();
    };
    for (const lang of langs.slice(1)) assert.deepEqual(keysOf(lang), keysOf('en'), `${lang} has the same keys as en`);
  });

  // --- Your profile (wardrobe grid) -----------------------------------------

  const cardButtons = page.locator('vinted-relist-button[data-context="closet"] .btn');
  const cardButtonOn = (id) => page.locator(`[data-testid="product-item-id-${id}--footer"] vinted-relist-button .btn`);

  await step("someone else's profile: no buttons and no request", async () => {
    const before = mock.calls.length;
    await page.goto(`${ORIGIN}/member/77-someone`);
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('vinted-relist-button').count(), 0);
    assert.deepEqual(mock.calls.slice(before).filter((c) => c.path.startsWith('/api/')), []);
  });

  const beforeCloset = mock.calls.length;
  await step('your profile: a button on every item that can be relisted (not sold or reserved), one request', async () => {
    await page.goto(`${ORIGIN}/member/${USER_ID}-me`);
    await cardButtonOn(111).waitFor({ timeout: 4000 });
    await page.waitForTimeout(500);
    assert.equal(await cardButtonOn(121).count(), 1, 'hidden items can be relisted');
    assert.equal(await cardButtonOn(131).count(), 0, 'not on sold items');
    assert.equal(await cardButtonOn(141).count(), 0, 'not on reserved items');
    assert.equal(await cardButtons.count(), 18, '20 cards minus sold and reserved');
    assert.equal((await cardButtonOn(111).innerText()).trim(), 'Neu einstellen');
    const closetCalls = callsOf('closet', beforeCloset);
    assert.equal(closetCalls.length, 1);
    assert.equal(closetCalls[0].query, '?page=1&per_page=96&order=relevance');
    const look = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid="product-item-id-111--footer"] vinted-relist-button').shadowRoot.querySelector('.btn');
      const bump = document.querySelector('[data-testid="product-item-id-111--footer"] [data-testid="bump-button"]');
      const c = getComputedStyle(btn);
      const b = getComputedStyle(bump);
      return { border: c.borderTopColor, sameAsBump: c.height === b.height && c.borderRadius === b.borderRadius && c.fontSize === b.fontSize, background: c.backgroundColor };
    });
    assert.deepEqual(look, { border: 'rgb(0, 119, 130)', sameAsBump: true, background: 'rgba(0, 0, 0, 0)' }, 'looks like the bump button');
  });

  await step('more cards while scrolling: buttons follow, the next page is loaded only when needed', async () => {
    await page.evaluate(() => {
      document.querySelector('.grid').append(document.querySelector('#more-cards').content.cloneNode(true));
    });
    await cardButtonOn(2096).waitFor({ timeout: 4000 });
    assert.equal(await cardButtons.count(), 98);
    const closetCalls = callsOf('closet', beforeCloset);
    assert.deepEqual(closetCalls.map((c) => c.query), ['?page=1&per_page=96&order=relevance', '?page=2&per_page=96&order=relevance']);
    assert.ok(closetCalls[1].at - closetCalls[0].at >= 900, 'pages are spaced out');
  });

  await step('a card reused for another item gets a button for that item', async () => {
    await page.evaluate(() => {
      document.querySelector('[data-testid="product-item-id-2001--footer"]').setAttribute('data-testid', 'product-item-id-2050--footer');
    });
    await page.waitForFunction(() => {
      const footer = document.querySelectorAll('[data-testid="product-item-id-2050--footer"]')[0];
      return footer && footer.querySelector('vinted-relist-button').dataset.itemId === '2050';
    });
    assert.equal(await page.locator('[data-testid="product-item-id-2050--footer"] vinted-relist-button').count(), 2);
  });

  const beforeCard = mock.calls.length;
  await step('relist from your profile: stays on the profile, marks the card, no reload', async () => {
    await resetPacing();
    await cardButtonOn(111).click();
    await page.locator('vinted-relist .item-title').filter({ hasText: 'Schwarzes' }).waitFor();
    assert.equal(page.url(), `${ORIGIN}/member/${USER_ID}-me`, 'the card link was not followed');
    await page.locator('vinted-relist input[value="delete"]').check();
    await goButton.click();
    await page.locator('vinted-relist .status.success').waitFor({ timeout: 15000 });
    assert.match(await status.innerText(), /Fertig! Das neue Angebot ist online\./);
    assert.equal(await page.locator('vinted-relist .status a').getAttribute('href'), `/items/${NEW_ITEM_ID}`);
    assert.deepEqual(kindsSince(beforeCard), ['photo', 'photo', 'photo', 'create', 'delete']);
    assert.equal(await goButton.isVisible(), false, 'nothing left to start');
    assert.equal(await cancelButton.innerText(), 'Schließen');
    assert.equal((await cardButtonOn(111).innerText()).trim(), '✓ Neu eingestellt');
    const opacity = await page.evaluate(() => document.querySelector('[data-testid="product-item-id-111"]').style.opacity);
    assert.equal(opacity, '0.45', 'the deleted original fades');
    await page.evaluate(() => (window.__noReload = true));
    await page.waitForTimeout(1500);
    assert.equal(page.url(), `${ORIGIN}/member/${USER_ID}-me`, 'did not navigate away');
    await cancelButton.click();
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.__noReload), true, 'no reload: the scroll position stays');
    assert.equal(await focused(), 'vinted-relist-button .btn done', 'focus is back on the card button');
  });

  await step("Back to someone else's profile while yours is still on screen: no request for their items", async () => {
    await page.goto(`${ORIGIN}/member/${USER_ID}-me`);
    await cardButtons.first().waitFor({ timeout: 4000 });
    const before = mock.calls.length;
    await backTo('/member/77-someone');
    await page.waitForTimeout(2500);
    assert.deepEqual(callsOf('closet', before), [], "your cards don't make us ask for their items");
    // The app draws their profile: their cards have no bump buttons.
    await pageNowShows('/member/77');
    await page.evaluate(() => document.querySelector('.grid').replaceChildren());
    await page.waitForTimeout(1000);
    assert.deepEqual(apiCallsSince(before), []);
  });

  // --- Misc ------------------------------------------------------------------

  await step('preview helper builds the payload without uploading', async () => {
    const before = mock.calls.length;
    const payload = await page.evaluate(() => window.__vintedRelist.preview('111'));
    assert.equal(payload.item.title, 'Schwarzes T-Shirt');
    assert.equal(payload.item.assigned_photos.length, 3);
    assert.equal(mock.calls.slice(before).filter((c) => !['load', 'image', 'closet'].includes(c.kind)).length, 0);
    const pacing = await page.evaluate(() => window.__vintedRelist.pacing());
    assert.equal(pacing.relistsLast24h, 1);
    assert.equal(pacing.reason, 'cooldown');
  });

  await step('clock changes: a relist "in the future" still counts, a far-off pause is capped at a day', async () => {
    const pacing = await page.evaluate(() => {
      localStorage.setItem('vintedRelist.history', JSON.stringify([Date.now() + 3600000]));
      localStorage.setItem('vintedRelist.pausedUntil', JSON.stringify(Date.now() + 365 * 86400000));
      return window.__vintedRelist.pacing();
    });
    assert.equal(pacing.relistsLast24h, 1);
    assert.equal(pacing.reason, 'paused');
    assert.ok(pacing.waitMs <= 86400000 && pacing.waitMs > 86000000, `waits ${pacing.waitMs} ms`);
    await resetPacing();
  });

  await step('no page errors and no unexpected API calls', async () => {
    assert.deepEqual(pageErrors.filter((e) => !/Failed to load resource/.test(e)), []);
    assert.deepEqual(callsOf('unexpected'), []);
  });
} finally {
  await context.close();
  await rm(userDataDir, { recursive: true, force: true });
}

if (failures) {
  console.log(`\n${failures} failing`);
  process.exit(1);
}
console.log('\nall passed');
