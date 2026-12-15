// Generates the store images into store/:
//   store/screenshots/<lang>-<n>.png  1280x800, the real extension on demo pages (en, de, fr, it, nl)
//   store/promo-small.png             440x280 small promo tile (Chrome Web Store)
//   store/promo-marquee.png           1400x560 marquee tile (Chrome Web Store, optional)
// The pages are neutral demo pages with drawn products, served by the test
// mock: nothing touches the real Vinted, and no real listing or person appears.
// Usage: npm run store-assets   (after npm run icons)
import { chromium } from 'playwright';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMock, USER_ID } from '../test/mock-vinted.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'store');
const ORIGIN = 'https://www.vinted.de';
const IMAGE_BASE = 'https://images1.vinted.net';
const RAW = { width: 1040, height: 540 }; // the page inside the framed screenshot
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"; // single quotes: also used in style="" attributes

const LANGS = {
  en: {
    locale: 'en-GB',
    shots: [
      ['Relist your items in one click', 'Right below “Edit listing”. Same photos, title, description, price, size and condition.'],
      ['Right from your profile', 'A Relist button on every item you can relist. Sold and reserved items are skipped.'],
      ['New listing first, then the original', 'The original is only deleted or hidden once the new listing exists. Or keep it.'],
      ['Built-in safeguards', 'A one-minute break between relists, a pause when Vinted limits requests, and checks against duplicate listings.'],
    ],
    disclaimer: 'Unofficial add-on. Not affiliated with or endorsed by Vinted. Demo page and products.',
    page: { edit: 'Edit listing', bump: 'Bump', hide: 'Hide', del: 'Delete', brand: 'Brand', size: 'Size', condition: 'Condition', colour: 'Colour', vgood: 'Very good', black: 'Black', sold: 'Sold', items: 'items', reviews: 'reviews' },
  },
  de: {
    locale: 'de-DE',
    shots: [
      ['Artikel mit einem Klick neu einstellen', 'Direkt unter „Bearbeiten“. Gleiche Fotos, Titel, Beschreibung, Preis, Größe und Zustand.'],
      ['Direkt aus deinem Profil', 'Ein Button an jedem Artikel, den du neu einstellen kannst. Verkaufte und reservierte Artikel werden übersprungen.'],
      ['Erst das neue Angebot, dann das Original', 'Das Original wird erst gelöscht oder verborgen, wenn das neue Angebot existiert. Oder du behältst es.'],
      ['Eingebaute Schutzmechanismen', 'Eine Minute Pause zwischen Neueinstellungen, Pause bei Vinted-Limits und Prüfungen gegen doppelte Angebote.'],
    ],
    disclaimer: 'Inoffizielle Erweiterung. Nicht mit Vinted verbunden oder von Vinted unterstützt. Demoseite und -artikel.',
    page: { edit: 'Bearbeiten', bump: 'Pushen', hide: 'Verbergen', del: 'Löschen', brand: 'Marke', size: 'Größe', condition: 'Zustand', colour: 'Farbe', vgood: 'Sehr gut', black: 'Schwarz', sold: 'Verkauft', items: 'Artikel', reviews: 'Bewertungen' },
  },
  fr: {
    locale: 'fr-FR',
    shots: [
      ['Remets tes articles en vente en un clic', "Juste sous « Modifier l'annonce ». Mêmes photos, titre, description, prix, taille et état."],
      ['Directement depuis ton profil', 'Un bouton sur chaque article que tu peux remettre en vente. Les articles vendus ou réservés sont ignorés.'],
      ["D'abord la nouvelle annonce, puis l'originale", "L'originale n'est supprimée ou masquée qu'une fois la nouvelle annonce créée. Ou garde-la."],
      ['Garde-fous intégrés', 'Une minute de pause entre deux remises en vente, une pause quand Vinted limite les requêtes, et des vérifications contre les doublons.'],
    ],
    disclaimer: 'Extension non officielle. Ni affiliée à Vinted, ni approuvée par Vinted. Page et articles de démonstration.',
    page: { edit: "Modifier l'annonce", bump: 'Booster', hide: 'Masquer', del: 'Supprimer', brand: 'Marque', size: 'Taille', condition: 'État', colour: 'Couleur', vgood: 'Très bon état', black: 'Noir', sold: 'Vendu', items: 'articles', reviews: 'évaluations' },
  },
  it: {
    locale: 'it-IT',
    shots: [
      ['Ripubblica i tuoi articoli con un clic', 'Subito sotto «Modifica annuncio». Stesse foto, titolo, descrizione, prezzo, taglia e condizioni.'],
      ['Direttamente dal tuo profilo', 'Un pulsante su ogni articolo che puoi ripubblicare. Gli articoli venduti o riservati vengono saltati.'],
      ["Prima il nuovo annuncio, poi l'originale", "L'originale viene eliminato o nascosto solo quando il nuovo annuncio esiste. Oppure tienilo."],
      ['Protezioni integrate', 'Un minuto di pausa tra due ripubblicazioni, una pausa quando Vinted limita le richieste e controlli contro gli annunci doppi.'],
    ],
    disclaimer: 'Estensione non ufficiale. Non affiliata a Vinted né approvata da Vinted. Pagina e articoli dimostrativi.',
    page: { edit: 'Modifica annuncio', bump: 'In evidenza', hide: 'Nascondi', del: 'Elimina', brand: 'Marca', size: 'Taglia', condition: 'Condizioni', colour: 'Colore', vgood: 'Ottime', black: 'Nero', sold: 'Venduto', items: 'articoli', reviews: 'recensioni' },
  },
  nl: {
    locale: 'nl-NL',
    shots: [
      ['Plaats je artikelen met één klik opnieuw', "Direct onder ‘Bewerken’. Dezelfde foto's, titel, beschrijving, prijs, maat en staat."],
      ['Direct vanuit je profiel', 'Een knop bij elk artikel dat je opnieuw kunt plaatsen. Verkochte en gereserveerde artikelen worden overgeslagen.'],
      ['Eerst de nieuwe advertentie, dan het origineel', 'Het origineel wordt pas verwijderd of verborgen als de nieuwe advertentie bestaat. Of je behoudt het.'],
      ['Ingebouwde beveiliging', 'Een minuut pauze tussen twee keer plaatsen, een pauze als Vinted verzoeken beperkt en controles tegen dubbele advertenties.'],
    ],
    disclaimer: 'Onofficiële extensie. Niet verbonden aan of goedgekeurd door Vinted. Demopagina en -artikelen.',
    page: { edit: 'Bewerken', bump: 'Bumpen', hide: 'Verbergen', del: 'Verwijderen', brand: 'Merk', size: 'Maat', condition: 'Staat', colour: 'Kleur', vgood: 'Zeer goed', black: 'Zwart', sold: 'Verkocht', items: 'artikelen', reviews: 'beoordelingen' },
  },
};

// Demo products: ids match the mock's wardrobe (111 active, 131 sold, 2001+ active).
const PRODUCTS = [
  { id: 111, shape: 'tshirt', color: '#25282d', price: 12, title: { en: 'Black T-shirt', de: 'Schwarzes T-Shirt', fr: 'T-shirt noir', it: 'T-shirt nera', nl: 'Zwart T-shirt' } },
  { id: 2001, shape: 'jacket', color: '#3d6a9e', price: 24, title: { en: 'Denim jacket', de: 'Jeansjacke', fr: 'Veste en jean', it: 'Giacca di jeans', nl: 'Spijkerjack' } },
  { id: 2002, shape: 'hoodie', color: '#e39a96', price: 15, title: { en: 'Pink hoodie', de: 'Rosa Hoodie', fr: 'Sweat à capuche rose', it: 'Felpa rosa', nl: 'Roze hoodie' } },
  { id: 2003, shape: 'trousers', color: '#c8b289', price: 18, title: { en: 'Beige chinos', de: 'Beige Chinohose', fr: 'Chino beige', it: 'Chino beige', nl: 'Beige chino' } },
  { id: 2004, shape: 'longsleeve', color: '#8a9099', price: 9, title: { en: 'Grey shirt', de: 'Graues Hemd', fr: 'Chemise grise', it: 'Camicia grigia', nl: 'Grijs overhemd' } },
  { id: 131, shape: 'dress', color: '#3f7d5a', price: 20, sold: true, title: { en: 'Green dress', de: 'Grünes Kleid', fr: 'Robe verte', it: 'Abito verde', nl: 'Groene jurk' } },
  { id: 2005, shape: 'longsleeve', color: '#7a2e3a', price: 14, title: { en: 'Burgundy jumper', de: 'Bordeaux Pullover', fr: 'Pull bordeaux', it: 'Maglione bordeaux', nl: 'Bordeauxrode trui' } },
  { id: 2006, shape: 'trousers', color: '#2f4b7c', price: 16, title: { en: 'Blue jeans', de: 'Blaue Jeans', fr: 'Jean bleu', it: 'Jeans blu', nl: 'Blauwe jeans' } },
  { id: 2007, shape: 'tshirt', color: '#f0bf4c', price: 6, title: { en: 'Yellow T-shirt', de: 'Gelbes T-Shirt', fr: 'T-shirt jaune', it: 'T-shirt gialla', nl: 'Geel T-shirt' } },
  { id: 2008, shape: 'dress', color: '#b6a1d4', price: 22, title: { en: 'Lilac dress', de: 'Fliederfarbenes Kleid', fr: 'Robe lilas', it: 'Abito lilla', nl: 'Lila jurk' } },
  { id: 2009, shape: 'hoodie', color: '#4f6b4a', price: 17, title: { en: 'Olive hoodie', de: 'Olivgrüner Hoodie', fr: 'Sweat olive', it: 'Felpa verde oliva', nl: 'Olijfgroene hoodie' } },
  { id: 2010, shape: 'jacket', color: '#2b2b2b', price: 30, title: { en: 'Black jacket', de: 'Schwarze Jacke', fr: 'Veste noire', it: 'Giacca nera', nl: 'Zwarte jas' } },
];
const BACKGROUNDS = [['#f2ede6', '#e4dbcf'], ['#eef1f4', '#dce2e9'], ['#f5f0ea', '#e8ddd1'], ['#edf0ec', '#dde3dc']];

const LONG = 'M100 105 L130 95 Q150 112 170 95 L200 105 L235 150 L250 290 L228 295 L210 175 L205 300 L95 300 L90 175 L72 295 L50 290 L65 150 Z';
const SHAPES = {
  tshirt: '<path d="M95 110 L130 95 Q150 115 170 95 L205 110 L245 160 L215 180 L200 160 L200 300 L100 300 L100 160 L85 180 L55 160 Z"/>',
  longsleeve: `<path d="${LONG}"/>`,
  hoodie: `<path d="M116 104 Q150 38 184 104 Q150 124 116 104 Z" opacity=".8"/><path d="${LONG}"/><rect x="116" y="228" width="68" height="40" rx="9" fill="#000" opacity=".12"/>`,
  jacket: `<path d="${LONG}"/><path d="M150 112 V300" stroke="#000" stroke-opacity=".25" stroke-width="3"/><path d="M130 95 L150 140 L170 95" fill="none" stroke="#000" stroke-opacity=".28" stroke-width="5"/>`,
  trousers: '<path d="M108 90 H192 L204 312 H164 L150 160 L136 312 H96 Z"/><rect x="108" y="90" width="84" height="14" fill="#000" opacity=".15"/>',
  dress: '<path d="M128 88 H172 L170 140 L214 312 H86 L130 140 Z"/><path d="M130 140 H170" stroke="#000" stroke-opacity=".2" stroke-width="4"/>',
};

function garmentSvg(product, variant = 0) {
  const bg = BACKGROUNDS[(PRODUCTS.indexOf(product) + variant) % BACKGROUNDS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400" width="600" height="800">
  <defs><linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bg[0]}"/><stop offset="1" stop-color="${bg[1]}"/></linearGradient>
  <filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="6" stdDeviation="8" flood-opacity=".18"/></filter></defs>
  <rect width="300" height="400" fill="url(#b)"/>
  <g fill="${product.color}" filter="url(#s)">${SHAPES[product.shape]}</g>
</svg>`;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const money = (locale, n) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(n);

const PAGE_CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; font: 14px/1.45 ${FONT}; color: #171717; background: #fff; }
  header { height: 56px; border-bottom: 1px solid #ececec; display: flex; align-items: center; gap: 24px; padding: 0 32px; }
  .logo { width: 96px; height: 22px; border-radius: 6px; background: #d5d9dd; }
  .search { flex: 1; max-width: 420px; height: 34px; border-radius: 6px; background: #f1f2f3; }
  .right { margin-left: auto; display: flex; gap: 16px; align-items: center; }
  .dot { width: 22px; height: 22px; border-radius: 50%; background: #e2e5e8; }
  .sell { height: 32px; width: 112px; border-radius: 6px; background: #cfd4d8; }
  .item { display: flex; gap: 32px; padding: 24px 32px; }
  .gallery { display: flex; gap: 10px; }
  .gallery .main { width: 330px; height: 440px; object-fit: cover; border-radius: 4px; }
  .thumbs { display: flex; flex-direction: column; gap: 10px; }
  .thumbs img { width: 104px; height: 139px; object-fit: cover; border-radius: 4px; }
  .details { width: 340px; border: 1px solid #ececec; border-radius: 6px; padding: 20px; align-self: flex-start; }
  .price { font-size: 24px; font-weight: 700; }
  h1 { font-size: 18px; margin: 4px 0 14px; font-weight: 600; }
  dl { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 12px; margin: 0 0 18px; color: #555; }
  dd { margin: 0; color: #171717; }
  .owner { display: grid; gap: 8px; }
  .btn { height: 36px; border-radius: 6px; font: 400 14px/18px ${FONT}; border: 1px solid #007782; background: #fff; color: #007782; }
  .btn.fill { background: #007782; color: #fff; }
  .btn.danger { border-color: #c2414f; color: #c2414f; }
  .profile { padding: 20px 32px; }
  .who { display: flex; gap: 16px; align-items: center; margin-bottom: 18px; }
  .avatar { width: 64px; height: 64px; border-radius: 50%; background: #d9e4e2; display: grid; place-items: center; font-weight: 700; color: #4a5a58; font-size: 20px; }
  .name { font-size: 18px; font-weight: 600; }
  .stars { color: #e0a100; } .stars span { color: #666; margin-left: 6px; }
  .count { font-weight: 600; margin-bottom: 10px; }
  .grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 14px; }
  .card { position: relative; }
  .card .img { position: relative; aspect-ratio: 3 / 4; border-radius: 4px; overflow: hidden; }
  .card .img img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .badge { position: absolute; left: 0; right: 0; bottom: 0; padding: 4px 8px; background: #2e7d4f; color: #fff; font-size: 12px; }
  .overlay { position: absolute; left: 0; right: 0; top: 0; aspect-ratio: 3 / 4; }
  .sum { padding-top: 6px; font-size: 12px; }
  .sum .t { color: #555; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sum .p { color: #171717; margin-bottom: 6px; }
  .bump { width: 100%; height: 32px; border-radius: 6px; border: 1px solid #007782; background: #fff; color: #007782; font: 400 12px/16px ${FONT}; }
  .bump:disabled { opacity: .45; }
`;

function shell(locale, body) {
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="iso-locale" content="${locale}">
<script src="https://marketplace-web-assets.vinted.com/_next/static/chunks/app.js"></script>
<style>${PAGE_CSS}</style></head><body><header><div class="logo"></div><div class="search"></div>
<div class="right"><div class="dot"></div><div class="dot"></div><div class="dot"></div><div class="sell"></div></div></header>${body}</body></html>`;
}

function itemPage(lang, product) {
  const { locale, page: p } = LANGS[lang];
  return shell(locale, `<main class="item">
  <div class="gallery"><img class="main" src="${IMAGE_BASE}/tc/photo_${product.id * 10 + 1}_full.jpeg">
    <div class="thumbs"><img src="${IMAGE_BASE}/tc/photo_${product.id * 10 + 2}.jpeg"><img src="${IMAGE_BASE}/tc/photo_${product.id * 10 + 3}.jpeg"></div></div>
  <aside class="details">
    <div class="price">${esc(money(locale, product.price))}</div>
    <h1>${esc(product.title[lang])}</h1>
    <dl><dt>${p.brand}</dt><dd>Basics</dd><dt>${p.size}</dt><dd>M</dd><dt>${p.condition}</dt><dd>${p.vgood}</dd><dt>${p.colour}</dt><dd>${p.black}</dd></dl>
    <div class="owner">
      <button class="btn fill" data-testid="item-bump-button">${esc(p.bump)}</button>
      <button class="btn" data-testid="item-hide-button">${esc(p.hide)}</button>
      <button class="btn" data-testid="item-edit-button">${esc(p.edit)}</button>
      <button class="btn danger" data-testid="item-delete-button">${esc(p.del)}</button>
    </div>
  </aside></main>`);
}

function profilePage(lang) {
  const { locale, page: p } = LANGS[lang];
  const cards = PRODUCTS.map((pr) => `<div class="card" data-testid="product-item-id-${pr.id}">
  <div class="img"><img src="${IMAGE_BASE}/tc/photo_${pr.id * 10 + 1}.jpeg">${pr.sold ? `<div class="badge">${esc(p.sold)}</div>` : ''}</div>
  <a class="overlay" data-testid="product-item-id-${pr.id}--overlay-link" href="/items/${pr.id}"></a>
  <div class="sum"><div class="t">${esc(pr.title[lang])}</div><div class="p">${esc(money(locale, pr.price))}</div>
    <div data-testid="product-item-id-${pr.id}--footer"><button class="bump" data-testid="bump-button"${pr.sold ? ' disabled' : ''}>${esc(p.bump)}</button></div></div>
</div>`).join('');
  return shell(locale, `<main class="profile">
  <section class="who"><div class="avatar">DS</div><div><div class="name">demo_seller</div><div class="stars">★★★★★<span>54 ${esc(p.reviews)}</span></div></div></section>
  <div class="count">${PRODUCTS.length} ${esc(p.items)}</div>
  <div class="grid">${cards}</div></main>`);
}

function frame(raw, [title, sub], disclaimer) {
  return `<!doctype html><html><body style="margin:0;width:1280px;height:800px;overflow:hidden;position:relative;
  background:linear-gradient(160deg,#08848f 0%,#00525a 100%);font-family:${FONT};color:#fff">
  <div style="padding:30px 120px 0">
    <div style="font-size:34px;font-weight:700;letter-spacing:-.01em">${esc(title)}</div>
    <div style="font-size:18px;opacity:.92;margin-top:6px">${esc(sub)}</div>
  </div>
  <div style="position:absolute;left:120px;top:146px;width:1040px;border-radius:12px;overflow:hidden;background:#fff;box-shadow:0 24px 64px rgba(0,0,0,.35)">
    <div style="height:34px;background:#eceff1;display:flex;align-items:center;gap:7px;padding:0 14px">
      <i style="width:11px;height:11px;border-radius:50%;background:#ff5f57"></i><i style="width:11px;height:11px;border-radius:50%;background:#febc2e"></i><i style="width:11px;height:11px;border-radius:50%;background:#28c840"></i>
      <div style="margin-left:18px;height:20px;width:420px;border-radius:5px;background:#fff"></div>
    </div>
    <img src="data:image/png;base64,${raw.toString('base64')}" style="display:block;width:1040px;height:540px">
  </div>
  <div style="position:absolute;left:0;right:0;bottom:16px;text-align:center;font-size:13px;opacity:.78">${esc(disclaimer)}</div>
</body></html>`;
}

await mkdir(path.join(outDir, 'screenshots'), { recursive: true });
const icon = await readFile(path.join(outDir, 'icon-512.png'));

// Draw the product photos once.
const browser = await chromium.launch();
const images = new Map(); // photo id -> jpeg
{
  const page = await browser.newPage({ viewport: { width: 600, height: 800 } });
  for (const product of PRODUCTS) {
    for (let v = 0; v < 3; v++) {
      await page.setContent(`<style>html,body{margin:0}</style>${garmentSvg(product, v)}`);
      images.set(product.id * 10 + v + 1, await page.screenshot({ type: 'jpeg', quality: 90 }));
    }
  }
  await page.close();
}

const shotsTaken = [];
for (const [lang, copy] of Object.entries(LANGS)) {
  const userDataDir = path.join(root, 'node_modules', '.cache', `store-assets-${lang}`);
  await rm(userDataDir, { recursive: true, force: true }); // start without saved relists or breaks
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    locale: copy.locale,
    viewport: RAW,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`],
  });
  try {
    const mock = createMock({
      pageOrigin: ORIGIN,
      imageBase: IMAGE_BASE,
      assetBase: 'https://marketplace-web-assets.vinted.com',
      jpeg: images.get(1111),
      renderImage: (p) => {
        const m = p.match(/photo_(\d+)/);
        return m ? images.get(Number(m[1])) : null;
      },
      renderPage: (p) => {
        if (/^\/member\/\d+/.test(p)) return profilePage(lang);
        const m = p.match(/^\/items\/(\d+)/);
        const product = m && PRODUCTS.find((pr) => pr.id === Number(m[1]));
        return product ? itemPage(lang, product) : null;
      },
      patchItems: (items) => {
        for (const pr of PRODUCTS) {
          const photos = [1, 2, 3].map((n) => {
            const id = pr.id * 10 + n;
            const url = `${IMAGE_BASE}/tc/photo_${id}.jpeg`;
            return { id, url, full_size_url: `${IMAGE_BASE}/tc/photo_${id}_full.jpeg`, thumbnails: [{ type: 'thumb150x210', url }] };
          });
          items[pr.id] = {
            ...items[111],
            id: pr.id,
            title: pr.title[lang],
            description: '',
            brand_id: 1,
            brand_dto: { id: 1, title: 'Basics' },
            price: { amount: pr.price.toFixed(1), currency_code: 'EUR' },
            photos,
          };
        }
      },
    });
    await context.route('**/*', async (route) => {
      const req = route.request();
      if (!/^https:\/\/([^/]+\.)?vinted\.(de|net|com)\//.test(req.url())) return route.abort();
      const res = mock.handle({ method: req.method(), url: req.url(), headers: await req.allHeaders(), body: req.postDataBuffer() });
      await route.fulfill({ status: res.status, headers: res.headers, body: res.body });
    });
    const page = context.pages()[0] || (await context.newPage());
    const q = `?locale=${copy.locale}`;
    const ext = (sel) => page.locator(`vinted-relist ${sel}`);
    const settle = async () => {
      await page.mouse.move(2, RAW.height - 2);
      await page.waitForTimeout(400);
    };
    const raw = [];

    // 1. Your item page with the dialog open
    await page.goto(`${ORIGIN}/items/111${q}`);
    const itemButton = page.locator('vinted-relist-button .btn');
    await itemButton.waitFor({ state: 'visible' });
    await itemButton.hover();
    await page.waitForTimeout(300);
    raw.push(await page.screenshot());

    // 2. Your profile with a button on every relistable item
    await page.goto(`${ORIGIN}/member/${USER_ID}-demo${q}`);
    await page.locator('vinted-relist-button').nth(PRODUCTS.length - 2).waitFor();
    await settle();
    raw.push(await page.screenshot());

    // 3. Relist from the profile: done
    await page.locator('[data-testid="product-item-id-111--footer"] vinted-relist-button .btn').click();
    await ext('.item-title').filter({ hasText: PRODUCTS[0].title[lang] }).waitFor();
    await ext('input[value="delete"]').check();
    await ext('.btn.primary').click();
    await ext('.status.success').waitFor({ timeout: 20000 });
    await settle();
    raw.push(await page.screenshot());
    await ext('.btn.secondary').click();

    // 4. The next relist waits for the break
    await page.locator('[data-testid="product-item-id-2001--footer"] vinted-relist-button .btn').waitFor();
    await page.evaluate(() => localStorage.setItem('vintedRelist.history', JSON.stringify([Date.now() - 18000])));
    await page.locator('[data-testid="product-item-id-2001--footer"] vinted-relist-button .btn').click();
    await ext('.hint').waitFor({ state: 'visible' });
    await settle();
    raw.push(await page.screenshot());

    const framePage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    for (let i = 0; i < raw.length; i++) {
      await framePage.setContent(frame(raw[i], copy.shots[i], copy.disclaimer));
      const file = path.join(outDir, 'screenshots', `${lang}-${i + 1}.png`);
      await framePage.screenshot({ path: file });
      shotsTaken.push(path.relative(root, file));
    }
    if (lang === 'en') await writeFile(path.join(outDir, '.raw-en-2.png'), raw[1]);
    await framePage.close();
  } finally {
    await context.close();
  }
}

// Promo tiles (English; the marquee can't be localized anyway).
const promoPage = await browser.newPage();
const iconData = `data:image/png;base64,${icon.toString('base64')}`;
const promoBg = 'linear-gradient(150deg,#00626b 0%,#003a40 100%)';
await promoPage.setViewportSize({ width: 440, height: 280 });
await promoPage.setContent(`<body style="margin:0;width:440px;height:280px;background:${promoBg};display:flex;align-items:center;gap:24px;padding:0 32px;box-sizing:border-box;font-family:${FONT};color:#fff">
  <img src="${iconData}" style="width:120px;height:120px;filter:drop-shadow(0 8px 18px rgba(0,0,0,.35))">
  <div><div style="font-size:31px;font-weight:800;line-height:1.05">Relist<br>Button</div>
  <div style="font-size:17px;opacity:.9;margin-top:6px">for Vinted</div>
  <div style="font-size:15px;margin-top:14px;font-weight:600">One click. Same listing.</div></div></body>`);
await promoPage.screenshot({ path: path.join(outDir, 'promo-small.png') });

const rawProfile = await readFile(path.join(outDir, '.raw-en-2.png'));
await promoPage.setViewportSize({ width: 1400, height: 560 });
await promoPage.setContent(`<body style="margin:0;width:1400px;height:560px;overflow:hidden;position:relative;background:${promoBg};font-family:${FONT};color:#fff">
  <div style="position:absolute;left:80px;top:110px;width:500px">
    <img src="${iconData}" style="width:96px;height:96px;filter:drop-shadow(0 8px 18px rgba(0,0,0,.35))">
    <div style="font-size:46px;font-weight:800;margin-top:18px;line-height:1.05">Relist Button for Vinted</div>
    <div style="font-size:21px;opacity:.92;margin-top:14px">Relist your own items in one click, with the same photos and details.</div>
  </div>
  <div style="position:absolute;left:660px;top:70px;width:900px;border-radius:12px;overflow:hidden;background:#fff;box-shadow:0 24px 64px rgba(0,0,0,.4)">
    <div style="height:30px;background:#eceff1"></div>
    <div style="overflow:hidden;height:440px"><img src="data:image/png;base64,${rawProfile.toString('base64')}" style="display:block;width:1040px;margin-top:-160px"></div>
  </div></body>`);
await promoPage.screenshot({ path: path.join(outDir, 'promo-marquee.png') });
await browser.close();
await rm(path.join(outDir, '.raw-en-2.png'), { force: true });

console.log([...shotsTaken, 'store/promo-small.png', 'store/promo-marquee.png'].join('\n'));
