// A small fake of the parts of Vinted the extension talks to. The response
// shapes follow what www.vinted.de returned in December 2026.
//
// handle({ method, url, headers, body }) -> { status, headers, body }

export const CSRF_TOKEN = '11111111-2222-4333-8444-555555555555';
export const NEW_ITEM_ID = 999;
export const USER_ID = 42;

function photo(id, imageBase) {
  const url = `${imageBase}/tc/photo_${id}.jpeg?s=sig`;
  return {
    id,
    image_no: 1,
    width: 600,
    height: 800,
    url,
    full_size_url: `${imageBase}/tc/photo_${id}_full.jpeg?s=sig`,
    is_main: true,
    is_hidden: false,
    high_resolution: { id: `03_hr_${id}`, orientation: 0, timestamp: 1797324676 },
    thumbnails: [
      { type: 'thumb70x100', url, width: 70, height: 100 },
      { type: 'thumb150x210', url, width: 150, height: 210 },
    ],
  };
}

function baseItem(id, overrides, imageBase, photoCount) {
  return {
    id,
    title: 'Schwarzes T-Shirt',
    description: 'Kaum getragen.\nGröße M.',
    brand_id: 363909,
    brand_dto: { id: 363909, title: 'Manstore', has_children: false, is_hvf: false, is_luxury: false },
    catalog_id: 77,
    color1: 'Schwarz',
    color1_id: 1,
    color2: 'Weiß',
    color2_id: 12,
    currency: 'EUR',
    domestic_shipment_price: null,
    international_shipment_price: null,
    imei: null,
    isbn: null,
    is_draft: false,
    item_alert: null,
    item_attributes: [
      { code: 'condition', ids: [6] },
      { code: 'size', ids: [207] },
    ],
    manufacturer: null,
    manufacturer_labelling: null,
    measurement_length: null,
    measurement_unit: null,
    measurement_width: null,
    model: null,
    ontology_collection_id: null,
    ontology_model_id: null,
    package_size_id: 1,
    photos: Array.from({ length: photoCount }, (_, i) => photo(id * 10 + i + 1, imageBase)),
    price: { amount: '12.0', currency_code: 'EUR' },
    promoted: false,
    shipment_prices: null,
    ...overrides,
  };
}

function parseMultipart(body, sourceJpeg) {
  const text = body.toString('latin1');
  const field = (name) => {
    const m = text.match(new RegExp(`name="${name.replace(/[[\]]/g, '\\$&')}"\\r\\n\\r\\n([^\\r]*)`));
    return m ? m[1] : null;
  };
  const file = text.match(/name="photo\[file\]"; filename="([^"]+)"\r\nContent-Type: ([^\r]+)\r\n\r\n/);
  let bytes = null;
  if (file) {
    const start = file.index + file[0].length;
    const end = text.indexOf('\r\n--', start);
    bytes = body.subarray(start, end === -1 ? undefined : end);
  }
  return {
    size: bytes ? bytes.length : 0,
    // false when the browser re-encoded the photo instead of passing the original bytes through
    sameAsSource: bytes ? bytes.equals(sourceJpeg) : null,
    type: field('photo[type]'),
    tempUuid: field('photo[temp_uuid]'),
    filename: file && file[1],
    contentType: file && file[2],
    // JPEG files start with FF D8 FF
    isJpeg: file ? text.slice(file.index + file[0].length, file.index + file[0].length + 3) === '\xff\xd8\xff' : false,
  };
}

// renderPage(path, locale) / renderImage(path) / patchItems(items) let
// scripts/store-assets.mjs show nicer demo pages; the tests don't use them.
export function createMock({ pageOrigin, imageBase, assetBase, jpeg, extraHead = '', renderPage = null, renderImage = null, patchItems = null }) {
  const calls = [];
  let photoSeq = 5000;
  let itemSeq = 1000;
  let photo401Pending = true; // the first photo upload answers 401 once, to exercise the session refresh
  let hideFailuresLeft = 1; // the first hide fails, the retry works
  let lostFailuresLeft = 1; // the first create of LOST fails with a 502, the next works
  let delete429Left = 1; // the first delete of DEL429 is rate-limited
  const wardrobe = []; // listings "created" behind a failed response; visibleAt: when they show up

  const items = {
    111: baseItem(111, {}, imageBase, 3),
    333: baseItem(333, { title: 'FAIL' }, imageBase, 1),
    // create succeeds on the server, but the client only sees a 502
    555: baseItem(555, { title: 'GATEWAY' }, imageBase, 2),
    // create fails with a 502 and nothing is created
    666: baseItem(666, { title: 'LOST' }, imageBase, 1),
    // create succeeds behind a 502, but the listing shows up in the wardrobe only 5 s later
    557: baseItem(557, { title: 'LATE' }, imageBase, 1),
    // create succeeds behind a 502, and the listing shows up only once the test reveals it
    558: baseItem(558, { title: 'GHOST' }, imageBase, 1),
    // deleting the original is rate-limited once
    1212: baseItem(1212, { title: 'DEL429' }, imageBase, 1),
    // create answers 429 (rate limited)
    777: baseItem(777, { title: 'RATE' }, imageBase, 1),
    // create answers DataDome's 403 with a captcha link
    888: baseItem(888, { title: 'CAPTCHA' }, imageBase, 1),
    // sold and reserved: the wardrobe says so (the edit data doesn't)
    131: baseItem(131, { title: 'VERKAUFT' }, imageBase, 1),
    141: baseItem(141, { title: 'RESERVIERT' }, imageBase, 1),
    // missing from the wardrobe
    999: baseItem(999, { title: 'UNBEKANNT' }, imageBase, 1),
    444: baseItem(444, {
      title: 'Handy',
      price: { amount: '12.5', currency_code: 'EUR' },
      model: { name: 'Mein Modell', metadata: { collection_id: 2 } },
    }, imageBase, 1),
  };
  if (patchItems) patchItems(items);
  const parcels = { 444: { dimensions: { height: '10', length: 20, width: 30 }, weight: 1.5 } };

  const json = (status, obj) => ({
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: Buffer.from(JSON.stringify(obj)),
  });

  // Your wardrobe as GET /wardrobe/:id/items?order=relevance lists it: four
  // special items first, then plain active ones (100 in all, so two pages of 96).
  const closetEntry = (id, flags = {}) => ({
    id,
    title: `Artikel ${id}`,
    can_edit: true,
    is_closed: false,
    is_hidden: false,
    is_reserved: false,
    is_draft: false,
    is_processing: false,
    item_closing_action: null,
    photos: [{ id: id * 10 + 1, url: `${imageBase}/tc/photo_${id * 10 + 1}.jpeg?s=sig` }],
    price: { amount: '5.0', currency_code: 'EUR' },
    ...flags,
  });
  const closet = [
    closetEntry(111),
    closetEntry(121, { is_hidden: true }),
    closetEntry(131, { is_closed: true, can_edit: false, item_closing_action: 'sold' }),
    closetEntry(141, { is_reserved: true }),
    ...Array.from({ length: 96 }, (_, i) => closetEntry(2001 + i)),
  ];
  // What the wardrobe API lists for you: the items behind the test item pages
  // first (all active; 999 is missing), then the profile's cards.
  const ownWardrobe = () => [
    ...Object.keys(items)
      .filter((id) => id !== '999' && !closet.some((e) => String(e.id) === id))
      .map((id) => closetEntry(Number(id))),
    ...closet,
  ];
  const otherCloset = Array.from({ length: 5 }, (_, i) => closetEntry(3001 + i, { can_edit: false }));

  // An item card like Vinted's; on your own profile its footer has a bump button.
  const card = (entry, own) => `
<div data-testid="product-item-id-${entry.id}" class="item-box">
  <div class="item-box__image"><img alt="" src="${entry.photos[0].url}"></div>
  <a data-testid="product-item-id-${entry.id}--overlay-link" class="item-box__overlay" href="/items/${entry.id}">${entry.title}</a>
  <div class="item-box__summary">
    <span data-testid="product-item-id-${entry.id}--price-text">5,00 €</span>
    ${own ? `<div data-testid="product-item-id-${entry.id}--footer"><div class="spacer"></div><button type="button" class="v-btn v-small" data-testid="bump-button">Pushen</button></div>` : ''}
  </div>
</div>`;

  // Like Vinted, item and profile pages name themselves in a canonical link.
  const doc = (title, locale, body, canonical = null) => Buffer.from(`<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="iso-locale" content="${locale}"><title>${title}</title>
${canonical ? `<link rel="canonical" href="${canonical}">\n` : ''}<script src="${assetBase}/_next/static/chunks/app.js"></script>
<style>
  body { font-family: Helvetica, Arial, sans-serif; }
  .v-actions { display: grid; gap: 8px; width: 360px; }
  .v-btn { height: 36px; padding: 0 16px; border: 1px solid rgb(0, 119, 130); border-radius: 6px; background: transparent;
    color: rgb(0, 119, 130); font: 375 14px / 18px Helvetica, Arial, sans-serif; }
  .v-btn.v-filled { background: rgb(0, 119, 130); color: #fff; border-color: transparent; }
  .v-btn.v-warning { border-color: rgb(204, 58, 75); color: rgb(204, 58, 75); }
  .v-btn.v-small { height: 32px; width: 100%; padding: 0 12px; font-size: 12px; line-height: 16px; }
  .item-box { width: 220px; display: inline-block; vertical-align: top; }
</style>${extraHead}</head>
<body>${body}</body></html>`);

  const pageHtml = (path, locale, origin) => {
    // A profile: the first 20 cards; the rest wait in a template ("scrolling" adds them).
    const member = path.match(/^\/member\/(\d+)(?:-[^/]*)?$/);
    if (member) {
      const own = Number(member[1]) === USER_ID;
      const list = own ? closet : otherCloset;
      return doc(path, locale, `<main><h1>${path}</h1>
<div class="grid">${list.slice(0, 20).map((e) => card(e, own)).join('')}</div>
<template id="more-cards">${list.slice(20).map((e) => card(e, own)).join('')}</template></main>`, `${origin}/member/${member[1]}`);
    }
    // Like Vinted, your own item page renders owner-only buttons (edit, delete, ...).
    const m = path.match(/^\/items\/(\d+)(?:-[^/]*)?$/);
    const ownerControls = m && items[m[1]]
      ? `<div class="v-actions">
  <button class="v-btn v-filled" data-testid="item-bump-button">Pushen</button>
  <button class="v-btn" data-testid="item-hide-button">Verstecken</button>
  <button class="v-btn" data-testid="item-edit-button">Angebot bearbeiten</button>
  <button class="v-btn v-warning" data-testid="item-delete-button">Löschen</button>
</div>`
      : '';
    return doc(path, locale, `<main><h1>${path}</h1>${ownerControls}<a id="to111" href="/items/111-schwarzes-t-shirt">item 111</a></main>`, m ? `${origin}${path}` : null);
  };

  function handle({ method, url, headers, body }) {
    const u = new URL(url);
    const path = u.pathname;
    const lower = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const call = { method, origin: u.origin, path, headers: lower, at: Date.now() };

    // Static assets on the CDN
    if (u.origin === new URL(assetBase).origin && path.endsWith('/app.js')) {
      return {
        status: 200,
        headers: { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' },
        body: Buffer.from(
          `window.__mockApp=1;function q(a){return a.headers.set("X-CSRF-Token","${CSRF_TOKEN}"),a}`
        ),
      };
    }
    if (u.origin === new URL(imageBase).origin && path.startsWith('/tc/')) {
      calls.push({ ...call, kind: 'image' });
      const body = (renderImage && renderImage(path)) || jpeg;
      return { status: 200, headers: { 'content-type': 'image/jpeg', 'access-control-allow-origin': '*' }, body };
    }
    if (u.origin !== pageOrigin) return { status: 404, headers: {}, body: Buffer.from('') };

    // API
    let m;
    if (method === 'GET' && (m = path.match(/^\/api\/v2\/item_upload\/items\/(\d+)$/))) {
      const item = items[m[1]];
      calls.push({ ...call, kind: 'load', id: m[1] });
      if (!item) return json(404, { code: 404, message: 'Not found' });
      return json(200, { item, parcel: parcels[m[1]] || null, code: 0 });
    }
    if (method === 'GET' && path === '/api/v2/users/current') {
      calls.push({ ...call, kind: 'me' });
      return json(200, { user: { id: USER_ID }, code: 0 });
    }
    if (method === 'GET' && (m = path.match(/^\/api\/v2\/wardrobe\/(\d+)\/items$/))) {
      if (u.searchParams.get('order') === 'relevance') {
        // what the profile page lists
        calls.push({ ...call, kind: 'closet', user: m[1], query: u.search });
        const list = Number(m[1]) === USER_ID ? ownWardrobe() : otherCloset;
        const perPage = Number(u.searchParams.get('per_page')) || 20;
        const page = Number(u.searchParams.get('page')) || 1;
        return json(200, {
          items: list.slice((page - 1) * perPage, page * perPage),
          pagination: { current_page: page, per_page: perPage, total_entries: list.length, total_pages: Math.ceil(list.length / perPage) },
          code: 0,
        });
      }
      // newest first: how the extension checks whether an unclear create went through
      calls.push({ ...call, kind: 'wardrobe', query: u.search });
      const visible = wardrobe.filter((it) => it.visibleAt <= Date.now()).map(({ visibleAt, ...it }) => it);
      return json(200, { items: visible, pagination: { total_entries: visible.length }, code: 0 });
    }
    if (method === 'POST' && path === '/web/api/auth/refresh') {
      calls.push({ ...call, kind: 'refresh' });
      return json(200, {});
    }
    if (method === 'POST' && path === '/api/v2/photos') {
      if (photo401Pending) {
        photo401Pending = false;
        calls.push({ ...call, kind: 'photo-401' });
        return json(401, { code: 100, message: 'Unauthorized' });
      }
      const part = parseMultipart(body, jpeg);
      const id = ++photoSeq;
      calls.push({ ...call, kind: 'photo', id, part });
      return json(200, {
        id,
        url: `${imageBase}/tc/new_${id}.jpeg`,
        temp_uuid: part.tempUuid,
        high_resolution: { id: `hr_${id}`, orientation: 0, timestamp: null },
        code: 0,
      });
    }
    if (method === 'POST' && path === '/api/v2/item_upload/items') {
      const payload = JSON.parse(body.toString('utf8'));
      const entry = { ...call, kind: 'create', payload };
      calls.push(entry);
      const gateway = (delayMs) => ({
        status: 502,
        headers: { 'content-type': 'text/html' },
        body: Buffer.from('<html><body>502 Bad Gateway</body></html>'),
        delayMs,
      });
      const hiddenFor = { GATEWAY: 0, LATE: 5000, GHOST: Infinity }[payload.item.title];
      if (hiddenFor !== undefined) {
        const id = ++itemSeq;
        const photos = payload.item.assigned_photos.map((p) => ({ id: p.id }));
        wardrobe.unshift({ id, title: payload.item.title, photos, visibleAt: Date.now() + hiddenFor });
        entry.createdId = id;
        return gateway(payload.item.title === 'GATEWAY' ? 1500 : 0);
      }
      if (payload.item.title === 'LOST' && lostFailuresLeft > 0) {
        lostFailuresLeft--;
        return gateway(0);
      }
      if (payload.item.title === 'RATE') {
        return { status: 429, headers: { 'content-type': 'text/plain', 'retry-after': '120' }, body: Buffer.from('Too Many Requests') };
      }
      if (payload.item.title === 'CAPTCHA') {
        return {
          status: 403,
          headers: { 'content-type': 'application/json', 'x-datadome': 'protected' },
          body: Buffer.from(JSON.stringify({ url: 'https://geo.captcha-delivery.com/captcha/?initialCid=test' })),
        };
      }
      if (payload.item.title === 'FAIL') {
        return json(400, {
          code: 99,
          message: 'Validation error',
          errors: [{ field: 'price', value: 'Der Preis ist zu niedrig' }],
        });
      }
      return json(200, { item: { id: NEW_ITEM_ID, title: payload.item.title }, after_upload_actions: [], code: 0 });
    }
    if (method === 'POST' && (m = path.match(/^\/api\/v2\/items\/(\d+)\/delete$/))) {
      calls.push({ ...call, kind: 'delete', id: m[1] });
      if (m[1] === '1212' && delete429Left > 0) {
        delete429Left--;
        return { status: 429, headers: { 'content-type': 'text/plain' }, body: Buffer.from('Too Many Requests') };
      }
      return json(200, { code: 0 });
    }
    if (method === 'PUT' && (m = path.match(/^\/api\/v2\/items\/(\d+)\/is_hidden$/))) {
      calls.push({ ...call, kind: 'hide', id: m[1], payload: JSON.parse(body.toString('utf8')) });
      if (hideFailuresLeft > 0) {
        hideFailuresLeft--;
        return json(500, { code: 500, message: 'Interner Fehler' });
      }
      return json(200, { code: 0 });
    }
    if (path.startsWith('/api/')) {
      calls.push({ ...call, kind: 'unexpected' });
      return json(404, { code: 404, message: `unexpected ${method} ${path}` });
    }

    // Pages
    if (method === 'GET') {
      const locale = u.searchParams.get('locale') || 'de-DE';
      const custom = renderPage && renderPage(path, locale);
      if (custom) return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(custom) };
      return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: pageHtml(path, locale, u.origin) };
    }
    return { status: 405, headers: {}, body: Buffer.from('') };
  }

  // Make listings hidden behind failed creates show up in the wardrobe.
  const reveal = () => wardrobe.forEach((it) => (it.visibleAt = 0));
  return { handle, calls, reveal };
}
