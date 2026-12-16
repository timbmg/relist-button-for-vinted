// Release helpers shared by the version hook and the release workflow.
//
//   node scripts/release-info.mjs check [tag]   versions agree (and match the tag), changelog has an entry
//   node scripts/release-info.mjs notes         prints the changelog entry of the current version
//   node scripts/release-info.mjs version       prints the current version
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

export function versions() {
  const script = read('src/relist.js').match(/const VERSION = '([^']+)';/);
  return {
    'package.json': JSON.parse(read('package.json')).version,
    'manifest.json': JSON.parse(read('manifest.json')).version,
    'src/relist.js': script ? script[1] : null,
  };
}

// The "## <version>" section of CHANGELOG.md, without its heading, or null.
export function releaseNotes(version) {
  const lines = read('CHANGELOG.md').split('\n');
  const start = lines.findIndex((l) => l.trim() === `## ${version}`);
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  const body = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
  return body || null;
}

export function check(tag) {
  const found = versions();
  const version = found['manifest.json'];
  const problems = [];
  for (const [file, v] of Object.entries(found)) {
    if (v !== version) problems.push(`${file} has version ${v}, manifest.json has ${version}`);
  }
  if (tag && tag !== `v${version}`) problems.push(`tag ${tag} doesn't match version ${version} (expected v${version})`);
  if (!releaseNotes(version)) problems.push(`CHANGELOG.md has no "## ${version}" section`);
  return { version, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, arg] = process.argv.slice(2);
  if (command === 'check') {
    const { version, problems } = check(arg);
    if (problems.length) {
      for (const p of problems) console.error(`✗ ${p}`);
      process.exit(1);
    }
    console.log(`✓ ${version}: versions agree${arg ? ', tag matches' : ''}, changelog entry found`);
  } else if (command === 'notes') {
    const version = versions()['manifest.json'];
    const notes = releaseNotes(version);
    if (!notes) {
      console.error(`CHANGELOG.md has no "## ${version}" section`);
      process.exit(1);
    }
    console.log(notes);
  } else if (command === 'version') {
    console.log(versions()['manifest.json']);
  } else {
    console.error('usage: node scripts/release-info.mjs check [tag] | notes | version');
    process.exit(2);
  }
}
