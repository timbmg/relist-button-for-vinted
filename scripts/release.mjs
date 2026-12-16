// Prepare a release: bump the version everywhere, commit and tag it.
//
//   1. Add a "## <new version>" section to CHANGELOG.md (it may stay uncommitted).
//   2. npm run release -- patch        (or minor, major, or an exact version like 1.2.0)
//   3. git push --follow-tags          (the tag starts the release workflow)
//
// Nothing is pushed by this script.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { check, releaseNotes, root, versions } from './release-info.mjs';

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

const bump = process.argv[2];
if (!bump) fail('usage: npm run release -- patch | minor | major | <x.y.z>');

const current = versions()['manifest.json'];
const parse = (v) => (/^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null);
const cur = parse(current);
if (!cur) fail(`current version ${current} is not x.y.z`);
let next;
if (bump === 'patch') next = [cur[0], cur[1], cur[2] + 1];
else if (bump === 'minor') next = [cur[0], cur[1] + 1, 0];
else if (bump === 'major') next = [cur[0] + 1, 0, 0];
else next = parse(bump) || fail(`"${bump}" is not patch, minor, major or x.y.z`);
const diff = next.findIndex((n, i) => n !== cur[i]);
if (diff < 0 || next[diff] < cur[diff]) fail(`${next.join('.')} is not newer than ${current}`);
const version = next.join('.');

// Only CHANGELOG.md may have uncommitted changes; everything else must be committed.
const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)
  .map((l) => l.slice(3))
  .filter((f) => f !== 'CHANGELOG.md');
if (dirty.length) fail(`commit or stash these first: ${dirty.join(', ')}`);
if (git('tag', '--list', `v${version}`)) fail(`tag v${version} already exists`);
if (!releaseNotes(version)) fail(`add a "## ${version}" section to CHANGELOG.md first`);

const edit = (file, fn) => {
  const p = path.join(root, file);
  const before = readFileSync(p, 'utf8');
  const after = fn(before);
  if (after === before) fail(`${file}: version not found`);
  writeFileSync(p, after);
};
edit('package.json', (s) => s.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));
edit('manifest.json', (s) => s.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));
edit('src/relist.js', (s) => s.replace(/const VERSION = '[^']+';/, `const VERSION = '${version}';`));
edit('package-lock.json', (s) => {
  const lock = JSON.parse(s);
  lock.version = version;
  if (lock.packages && lock.packages['']) lock.packages[''].version = version;
  return JSON.stringify(lock, null, 2) + '\n';
});

const { problems } = check(`v${version}`);
if (problems.length) fail(problems.join('; '));

git('add', 'package.json', 'package-lock.json', 'manifest.json', 'src/relist.js', 'CHANGELOG.md');
git('commit', '-q', '-m', `Release ${version}`);
git('tag', '-a', `v${version}`, '-m', `Release ${version}`);
console.log(`✓ ${current} → ${version}: committed and tagged v${version}`);
console.log('\nTo publish to both stores, push the commit and the tag:\n\n  git push --follow-tags\n');
