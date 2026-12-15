// Renders the SVG icons to the PNG sizes the manifest and the stores need.
// Usage: npm run icons
import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svg = {
  full: await readFile(path.join(root, 'icons/icon.svg'), 'utf8'),
  small: await readFile(path.join(root, 'icons/icon-small.svg'), 'utf8'),
};

// [file, canvas size, artwork size, svg]. The 128 px icon follows Chrome's
// guideline of 96 px artwork with 16 px of transparent padding on each side.
const outputs = [
  ['icons/icon-16.png', 16, 16, svg.small],
  ['icons/icon-32.png', 32, 32, svg.full],
  ['icons/icon-48.png', 48, 48, svg.full],
  ['icons/icon-128.png', 128, 96, svg.full],
  ['store/icon-512.png', 512, 512, svg.full], // for listings, README, social preview
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await mkdir(path.join(root, 'store'), { recursive: true });
  for (const [file, size, art, markup] of outputs) {
    await page.setViewportSize({ width: size, height: size });
    const pad = (size - art) / 2;
    await page.setContent(
      `<style>html,body{margin:0;background:transparent}svg{display:block;width:${art}px;height:${art}px;margin:${pad}px}</style>${markup}`
    );
    const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    await writeFile(path.join(root, file), png);
    console.log(file);
  }
} finally {
  await browser.close();
}
