// Builds what you upload to the stores:
//   dist/chrome/   + dist/relist-button-for-vinted-<version>-chrome.zip    Chrome Web Store (also Edge Add-ons)
//   dist/firefox/  + dist/relist-button-for-vinted-<version>-firefox.zip   addons.mozilla.org
// Only the files the extension needs go in. The Chrome build leaves out the
// Firefox-only manifest key, which Chrome would flag as unrecognized.
// Usage: npm run build
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const FILES = [
  '_locales',
  'src/relist.js',
  'icons/icon-16.png',
  'icons/icon-32.png',
  'icons/icon-48.png',
  'icons/icon-128.png',
];

const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
const source = await readFile(path.join(root, 'src/relist.js'), 'utf8');
const scriptVersion = (source.match(/const VERSION = '([^']+)'/) || [])[1];
if (scriptVersion !== manifest.version) {
  throw new Error(`version mismatch: manifest.json ${manifest.version}, src/relist.js ${scriptVersion}`);
}

const targets = {
  chrome: (m) => {
    const out = { ...m };
    delete out.browser_specific_settings;
    return out;
  },
  firefox: (m) => {
    const out = { ...m };
    delete out.minimum_chrome_version;
    return out;
  },
};

await mkdir(dist, { recursive: true });
for (const [target, adapt] of Object.entries(targets)) {
  const dir = path.join(dist, target);
  await rm(dir, { recursive: true, force: true });
  for (const file of FILES) await cp(path.join(root, file), path.join(dir, file), { recursive: true });
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(adapt(manifest), null, 2) + '\n');

  const zip = path.join(dist, `relist-button-for-vinted-${manifest.version}-${target}.zip`);
  await rm(zip, { force: true });
  execFileSync('zip', ['-r', '-X', '-q', zip, '.', '-x', '.*'], { cwd: dir });
  const listing = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split('\n');
  console.log(`${path.relative(root, zip)} (${listing.filter((f) => !f.endsWith('/')).length} files)`);
}
