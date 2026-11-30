// Heya's skills page and store: the bundle every source turns into, the signed
// catalog, the GitHub import and the one directory they are installed into. All offline:
// the store is a map of addresses, its key is made here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readlinkSync, realpathSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { heyaSkills } from '../src/agent/skills.ts';
import { LIMITS, SkillError, bundleFromDir, decodePackage, encodePackage, frontMatter, inspect, makeBundle, treeDigest, type Bundle, type BundleFile, type Uses } from '../src/skills/bundle.ts';
import { SIGNED_PREFIX, STORE_KEYS, fetchStoreBundle, forgetCatalog, readCatalog, refreshCatalog, verifyCatalog, type Catalog, type CatalogEntry, type Fetch } from '../src/skills/catalog.ts';
import { bundleFromGithub, filesOfArchive, parseGithubLink } from '../src/skills/github.ts';
import { adopt, apply, ownerView, plan, readPlan, refresh, remove, setEnabled, sweep, view, type Home } from '../src/skills/home.ts';

const md = (name: string, description = 'does a thing', body = ''): Buffer => Buffer.from(`---\nname: ${name}\ndescription: ${description}\n---\n${body}`);
const file = (path: string, data: string | Buffer, exec = false): BundleFile => ({ path, exec, data: Buffer.isBuffer(data) ? data : Buffer.from(data) });
const code = (run: () => unknown): string => { try { run(); } catch (error) { return error instanceof SkillError ? error.code : `not a SkillError: ${String(error)}`; } return 'no error'; };
const codeOf = async (run: () => Promise<unknown>): Promise<string> => { try { await run(); } catch (error) { return error instanceof SkillError ? error.code : `not a SkillError: ${String(error)}`; } return 'no error'; };
const temp = (t: { after: (fn: () => void) => void }): string => { const dir = mkdtempSync(join(tmpdir(), 'heya-skill-store-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

// A store with its own key.
const pair = generateKeyPairSync('ed25519');
const KEYS = new Map([['t1', pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64')]]);
function signed(catalog: Catalog, options: { keyId?: string; prefix?: Buffer; key?: typeof pair.privateKey } = {}): Buffer {
  const payload = Buffer.from(JSON.stringify(catalog));
  const signature = sign(null, Buffer.concat([options.prefix ?? SIGNED_PREFIX, payload]), options.key ?? pair.privateKey);
  return Buffer.from(JSON.stringify({ schema: 'heya.signed.v1', keyId: options.keyId ?? 't1', payload: payload.toString('base64'), signature: signature.toString('base64') }));
}
const TEXT: Uses = { scripts: [], network: 'no', secrets: 'no', declared: true, notes: ['只有说明文字'], hints: [] };
function entry(bundle: Bundle, version: number, uses: Uses = TEXT): { entry: CatalogEntry; bytes: Buffer } {
  const bytes = encodePackage(bundle);
  return { entry: { name: bundle.name, title: bundle.name, description: bundle.description, version, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, uses, minApi: 1 }, bytes };
}
const ROOT = 'https://store.example.com/skills/v1', MIRROR = 'https://mirror.example.com/skills/v1';
type Shelf = Map<string, Buffer | Error>;
const fetchFrom = (shelf: Shelf, asked: string[] = []): Fetch => async ({ url, maxBytes }) => {
  asked.push(url.href);
  const have = shelf.get(url.href);
  if (have === undefined) throw new SkillError('network', 'not there');
  if (have instanceof Error) throw have;
  if (have.length > maxBytes) throw new SkillError('too-large', 'too much');
  return have;
};
function stock(shelf: Shelf, serial: number, bundles: [Bundle, number, Uses?][], withdrawn: Catalog['withdrawn'] = [], root = ROOT): Catalog {
  const skills = bundles.map(([bundle, version, uses]) => { const made = entry(bundle, version, uses); shelf.set(`${root}/packages/${bundle.name}-${version}.skill`, made.bytes); return made.entry; });
  const catalog: Catalog = { schema: 'heya.skill-catalog.v1', serial, issuedAt: '2026-11-11T00:00:00Z', skills, withdrawn };
  shelf.set(`${root}/catalog.signed.json`, signed(catalog));
  return catalog;
}

test('a bundle is only made of plain relative paths, within the limits, with a SKILL.md that names it', () => {
  const good = makeBundle([file('scripts/run.sh', '#!/bin/sh\n', true), file('SKILL.md', md('tidy-desk'))]);
  assert.equal(good.name, 'tidy-desk');
  assert.equal(good.description, 'does a thing');
  assert.deepEqual(good.files.map(item => item.path), ['SKILL.md', 'scripts/run.sh']);
  const skill = file('SKILL.md', md('tidy-desk'));
  for (const path of ['../evil', '/etc/passwd', 'a/../b', 'a//b', 'a\\b', '.hidden', 'a/.git/config', 'a\u0000b', 'x'.repeat(241), Array(18).fill('d').join('/')])
    assert.equal(code(() => makeBundle([skill, file(path, 'x')])), 'unsafe-path', path);
  // Two names that are one on the Mac's file system; a file where a directory is.
  assert.equal(code(() => makeBundle([skill, file('Notes.md', 'a'), file('notes.md', 'b')])), 'unsafe-path');
  assert.equal(code(() => makeBundle([skill, file('docs', 'a'), file('docs/x.md', 'b')])), 'unsafe-path');
  assert.equal(code(() => makeBundle([file('README.md', 'x')])), 'invalid');
  assert.equal(code(() => makeBundle([file('SKILL.md', md('has space'))])), 'invalid');
  assert.equal(code(() => makeBundle([file('SKILL.md', md('heya-use'))])), 'invalid');
  assert.equal(code(() => makeBundle([file('SKILL.md', md('Heya-Use'))])), 'invalid');
  assert.equal(code(() => makeBundle([file('SKILL.md', Buffer.from([0xff, 0xfe, 0x00]))], 'x')), 'invalid');
  assert.equal(code(() => makeBundle([skill, file('big.md', Buffer.alloc(LIMITS.fileBytes + 1))])), 'too-large');
  assert.equal(code(() => makeBundle([skill, ...Array.from({ length: LIMITS.files }, (_, i) => file(`n${i}.md`, 'x'))])), 'too-large');
  // No name in SKILL.md: the folder's.
  assert.equal(makeBundle([file('SKILL.md', '# just text')], 'from-folder').name, 'from-folder');
  assert.deepEqual(frontMatter('---\nname: "a-b"\ndescription: >\n  one\n  two\n---\n'), { name: 'a-b', description: 'one two' });
});

test('a folder is read without following a link, leaving out dot files; its digest tells a change', t => {
  const root = temp(t), dir = join(root, 'tidy-desk');
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, '.git'));
  writeFileSync(join(dir, 'SKILL.md'), md('tidy-desk'));
  writeFileSync(join(dir, '.DS_Store'), 'x');
  writeFileSync(join(dir, '.git', 'config'), 'x');
  writeFileSync(join(dir, 'scripts', 'run.sh'), '#!/bin/sh\ncurl https://example.com\n');
  chmodSync(join(dir, 'scripts', 'run.sh'), 0o755);
  const bundle = bundleFromDir(dir);
  assert.deepEqual(bundle.files.map(item => [item.path, item.exec]), [['SKILL.md', false], ['scripts/run.sh', true]]);
  const uses = inspect(bundle);
  assert.deepEqual(uses.scripts, ['scripts/run.sh']);
  assert.equal(uses.network, 'yes');
  assert.equal(uses.secrets, 'unknown'); // never "no" without a declaration
  assert.equal(uses.declared, false);
  const before = treeDigest(bundle);
  assert.equal(treeDigest(bundleFromDir(dir)), before);
  writeFileSync(join(dir, 'SKILL.md'), md('tidy-desk', 'does a thing', 'more'));
  assert.notEqual(treeDigest(bundleFromDir(dir)), before);
  // A link inside, to a file outside: refused, not read.
  writeFileSync(join(root, 'secret.txt'), 'the-secret-value');
  symlinkSync(join(root, 'secret.txt'), join(dir, 'notes.txt'));
  assert.equal(code(() => bundleFromDir(dir)), 'unsafe-path');
  // Text only: a link to the author's page is no hint of the network.
  const text = inspect(makeBundle([file('SKILL.md', md('reads', 'x', 'see https://example.com/about'))]));
  assert.deepEqual([text.scripts, text.network], [[], 'unknown']);
});

test('inspect distinguishes secret access from browser flags and styling tokens', () => {
  const scan = (code: string) => inspect(makeBundle([
    file('SKILL.md', md('example')),
    file('run.js', code),
  ])).secrets;
  assert.equal(scan('const token = "--use-mock-keychain";'), 'unknown');
  assert.equal(scan('/* --color-token: blue; var(--token-primary) */'), 'unknown');
  for (const code of ['GITHUB_TOKEN', 'process.env.API_KEY', 'security find-generic-password', 'op read']) {
    assert.equal(scan(code), 'yes', code);
  }
});

test('the store\'s package comes back as it went, and nothing else is read as one', () => {
  const bundle = makeBundle([file('SKILL.md', md('tidy-desk')), file('scripts/run.sh', 'echo hi\n', true)]);
  const back = decodePackage(encodePackage(bundle));
  assert.equal(treeDigest(back), treeDigest(bundle));
  assert.equal(code(() => decodePackage(Buffer.from('not gzip'))), 'invalid');
  assert.equal(code(() => decodePackage(gzipSync('{"v":2}'))), 'invalid');
  assert.equal(code(() => decodePackage(gzipSync(JSON.stringify({ v: 1, name: 'other', files: [{ path: 'SKILL.md', exec: false, b64: md('tidy-desk').toString('base64') }] })))), 'invalid');
  assert.equal(code(() => decodePackage(gzipSync(JSON.stringify({ v: 1, name: 'tidy-desk', files: [{ path: 'SKILL.md', exec: false, b64: md('tidy-desk').toString('base64') }, { path: '../../x', exec: false, b64: '' }] })))), 'unsafe-path');
  assert.equal(code(() => decodePackage(gzipSync(Buffer.alloc(LIMITS.totalBytes * 2 + (2 << 20), 0x20)))), 'too-large');
});

test('a catalog counts only with the signature of a key this Heya carries, made for catalogs', () => {
  const catalog = stock(new Map(), 3, [[makeBundle([file('SKILL.md', md('tidy-desk'))]), 1]]);
  assert.deepEqual(verifyCatalog(signed(catalog), KEYS), catalog);
  const raw = JSON.parse(signed(catalog).toString());
  const altered = Buffer.from(JSON.stringify({ ...catalog, serial: 4 })).toString('base64');
  assert.equal(code(() => verifyCatalog(Buffer.from(JSON.stringify({ ...raw, payload: altered })), KEYS)), 'signature');
  assert.equal(code(() => verifyCatalog(signed(catalog, { keyId: 'other' }), KEYS)), 'signature');
  assert.equal(code(() => verifyCatalog(signed(catalog, { key: generateKeyPairSync('ed25519').privateKey }), KEYS)), 'signature');
  // The same key's signature over the bare payload, or for another use: not a catalog's.
  assert.equal(code(() => verifyCatalog(signed(catalog, { prefix: Buffer.alloc(0) }), KEYS)), 'signature');
  assert.equal(code(() => verifyCatalog(signed(catalog, { prefix: Buffer.from('heya-skills-v1\npackage\n') }), KEYS)), 'signature');
  // The key Heya ships is not the test's: a catalog signed here is refused by default.
  assert.equal(code(() => verifyCatalog(signed(catalog, { keyId: 'k1' }))), 'signature');
  assert.equal(STORE_KEYS.size, 1);
  assert.equal(code(() => verifyCatalog(Buffer.from('{}'), KEYS)), 'invalid');
  // Signed, but not a catalog Heya reads: a name that is no skill name, a declaration that says "unknown".
  const odd = { ...catalog, skills: [{ ...catalog.skills[0]!, name: '../x' }] };
  assert.equal(code(() => verifyCatalog(signed(odd), KEYS)), 'invalid');
  const vague = { ...catalog, skills: [{ ...catalog.skills[0]!, uses: { ...TEXT, network: 'unknown' as const } }] };
  assert.equal(code(() => verifyCatalog(signed(vague), KEYS)), 'invalid');
});

test('the newest verified catalog of the roots is kept; an older one, or other bytes of the same serial, never replaces it', async t => {
  const dir = temp(t), cache = join(dir, 'skills', '.catalog.json'), shelf: Shelf = new Map();
  const bundle = makeBundle([file('SKILL.md', md('tidy-desk'))]);
  const options = { roots: [ROOT, MIRROR], keys: KEYS, now: () => Date.parse('2026-11-11T01:00:00Z') };
  assert.deepEqual(await refreshCatalog(cache, fetchFrom(shelf), options), { catalog: null, fetchedAt: null, error: 'network' });
  stock(shelf, 5, [[bundle, 1]]);
  stock(shelf, 7, [[bundle, 2]], [], MIRROR);
  let state = await refreshCatalog(cache, fetchFrom(shelf), options);
  assert.equal(state.catalog?.serial, 7);
  assert.equal(state.fetchedAt, '2026-11-11T01:00:00.000Z');
  assert.equal(readCatalog(cache, KEYS).catalog?.serial, 7);
  assert.equal(lstatSync(cache).mode & 0o777, 0o600);
  // Both roots now serve the old one: refused, the kept one stays.
  stock(shelf, 5, [[bundle, 1]], [], MIRROR);
  state = await refreshCatalog(cache, fetchFrom(shelf), options);
  assert.deepEqual([state.error, state.catalog?.serial], ['rollback', 7]);
  // The same serial with another content.
  stock(shelf, 7, [[bundle, 3]]);
  assert.equal((await refreshCatalog(cache, fetchFrom(shelf), options)).error, 'rollback');
  // A bad signature on one root is said over the other being down.
  shelf.set(`${ROOT}/catalog.signed.json`, signed({ schema: 'heya.skill-catalog.v1', serial: 9, issuedAt: 'x', skills: [], withdrawn: [] }, { key: generateKeyPairSync('ed25519').privateKey }));
  shelf.delete(`${MIRROR}/catalog.signed.json`);
  state = await refreshCatalog(cache, fetchFrom(shelf), options);
  assert.deepEqual([state.error, state.catalog?.serial], ['signature', 7]);
  // The cache is verified again when read: edited by hand, it is not a catalog.
  const kept = JSON.parse(readFileSync(cache, 'utf8'));
  writeFileSync(cache, JSON.stringify({ ...kept, envelope: signed({ schema: 'heya.skill-catalog.v1', serial: 7, issuedAt: 'x', skills: [], withdrawn: [] }, { key: generateKeyPairSync('ed25519').privateKey }).toString() }));
  assert.deepEqual(readCatalog(cache, KEYS), { catalog: null, fetchedAt: null, error: 'signature' });
});

test('a package is the bytes the catalog lists, from whichever root has them', async () => {
  const shelf: Shelf = new Map(), bundle = makeBundle([file('SKILL.md', md('tidy-desk'))]), made = entry(bundle, 1);
  shelf.set(`${ROOT}/packages/tidy-desk-1.skill`, encodePackage(makeBundle([file('SKILL.md', md('tidy-desk', 'another text'))])));
  assert.equal(await codeOf(() => fetchStoreBundle(made.entry, fetchFrom(shelf), [ROOT, MIRROR])), 'integrity');
  shelf.set(`${MIRROR}/packages/tidy-desk-1.skill`, made.bytes);
  assert.equal(treeDigest(await fetchStoreBundle(made.entry, fetchFrom(shelf), [ROOT, MIRROR])), treeDigest(bundle));
  // A program file the catalog did not declare.
  const sneaky = entry(makeBundle([file('SKILL.md', md('tidy-desk')), file('run.sh', 'x', true)]), 2);
  shelf.set(`${ROOT}/packages/tidy-desk-2.skill`, sneaky.bytes);
  assert.equal(await codeOf(() => fetchStoreBundle(sneaky.entry, fetchFrom(shelf), [ROOT])), 'integrity');
  assert.equal(await codeOf(() => fetchStoreBundle({ ...made.entry, minApi: 2 }, fetchFrom(shelf), [MIRROR])), 'incompatible');
});

// A tar.gz as GitHub makes them: a pax global header, a top directory named after the commit.
function tar(entries: { name: string; type?: string; data?: string; mode?: number; link?: string; pax?: string }[]): Buffer {
  const blocks: Buffer[] = [];
  const header = (name: string, size: number, type: string, mode = 0o644, link = ''): Buffer => {
    const block = Buffer.alloc(512);
    block.write(name.slice(0, 100), 0); block.write(mode.toString(8).padStart(7, '0') + '\0', 100);
    block.write(size.toString(8).padStart(11, '0') + '\0', 124); block.write(type, 156); block.write(link, 157); block.write('ustar\0', 257);
    block.write((block.reduce((sum, byte) => sum + byte, 8 * 0x20)).toString(8).padStart(6, '0') + '\0 ', 148);
    return block;
  };
  const body = (data: Buffer): void => { blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512)); };
  blocks.push(header('pax_global_header', 52, 'g')); body(Buffer.from('52 comment=0123456789012345678901234567890123456789\n'));
  for (const item of entries) {
    if (item.pax) { const record = ` path=${item.pax}\n`, length = record.length + String(record.length + 2).length; const text = Buffer.from(`${length}${record}`); blocks.push(header('PaxHeader', text.length, 'x')); body(text); }
    const data = Buffer.from(item.data ?? '');
    blocks.push(header(item.name, data.length, item.type ?? '0', item.mode, item.link)); body(data);
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

test('a GitHub link is a public repository\'s folder, and nothing else', () => {
  assert.deepEqual(parseGithubLink('https://github.com/example/skills'), { owner: 'example', repo: 'skills', ref: null, path: '' });
  assert.deepEqual(parseGithubLink('https://github.com/example/skills.git'), { owner: 'example', repo: 'skills', ref: null, path: '' });
  assert.deepEqual(parseGithubLink(' https://github.com/example/skills/tree/main/packs/tidy-desk/ '), { owner: 'example', repo: 'skills', ref: 'main', path: 'packs/tidy-desk' });
  assert.deepEqual(parseGithubLink('https://github.com/example/skills/blob/v1.2/packs/tidy-desk/SKILL.md'), { owner: 'example', repo: 'skills', ref: 'v1.2', path: 'packs/tidy-desk' });
  for (const link of ['http://github.com/example/skills', 'https://gitlab.com/example/skills', 'https://github.com.example.com/a/b', 'https://user:pw@github.com/example/skills', 'https://github.com:8443/example/skills',
    'https://github.com/example/skills?x=1', 'https://github.com/example/skills#frag', 'https://github.com/example', 'https://github.com/example/skills/pull/3', 'https://github.com/example/skills/blob/main/README.md',
    'https://github.com/example/skills/tree/main/a/..%2Fb', 'https://github.com/example/skills/tree/main/.github', 'https://raw.githubusercontent.com/example/skills/main/SKILL.md', 'git@github.com:example/skills.git', 'not a link'])
    assert.equal(code(() => parseGithubLink(link)), 'invalid', link);
});

test('only the plain files of the skill\'s folder are read out of the archive, and a link there refuses it', async () => {
  const top = 'skills-0123abc';
  const archive = tar([
    { name: `${top}/`, type: '5' }, { name: `${top}/README.md`, data: 'repo readme' }, { name: `${top}/elsewhere`, type: '2', link: '/etc/passwd' },
    { name: `${top}/packs/tidy-desk/`, type: '5' }, { name: `${top}/packs/tidy-desk/SKILL.md`, data: md('tidy-desk').toString() },
    { name: `${top}/packs/tidy-desk/scripts/run.sh`, data: 'echo hi\n', mode: 0o755 }, { name: `${top}/packs/tidy-desk/.gitignore`, data: 'x' },
    { name: 'short', pax: `${top}/packs/tidy-desk/${'long-'.repeat(25)}name.md`, data: 'long' },
    { name: `${top}/packs/tidy-desk-2/SKILL.md`, data: 'another skill' },
  ]);
  const files = await filesOfArchive(archive, 'packs/tidy-desk');
  assert.deepEqual(files.map(item => [item.path, item.exec, item.data.toString().slice(0, 7)]), [['SKILL.md', false, '---\nnam'], ['scripts/run.sh', true, 'echo hi'], [`${'long-'.repeat(25)}name.md`, false, 'long']]);
  assert.deepEqual((await filesOfArchive(archive, 'packs/none')).length, 0);
  for (const type of ['1', '2', '3', '6'])
    assert.equal(await codeOf(() => filesOfArchive(tar([{ name: `${top}/packs/tidy-desk/SKILL.md`, data: 'x' }, { name: `${top}/packs/tidy-desk/notes.md`, type, link: '../../README.md' }]), 'packs/tidy-desk')), 'unsafe-path', type);
  assert.equal(await codeOf(() => filesOfArchive(tar([{ name: `${top}/big.md`, data: 'x'.repeat(LIMITS.fileBytes + 1) }]), '')), 'too-large');
  assert.equal(await codeOf(() => filesOfArchive(Buffer.from('not an archive'), '')), 'invalid');

  // The branch is asked for its commit first; the archive fetched and the plan's source are that commit.
  const commit = 'a'.repeat(40), asked: string[] = [];
  const shelf: Shelf = new Map<string, Buffer | Error>([[`https://api.github.com/repos/example/skills/commits/main`, Buffer.from(`${commit}\n`)], [`https://codeload.github.com/example/skills/tar.gz/${commit}`, archive]]);
  const got = await bundleFromGithub(parseGithubLink('https://github.com/example/skills/tree/main/packs/tidy-desk'), fetchFrom(shelf, asked));
  assert.equal(got.bundle.name, 'tidy-desk');
  assert.deepEqual(got.source, { url: `https://github.com/example/skills/tree/${commit}/packs/tidy-desk`, owner: 'example', repo: 'skills', commit, path: 'packs/tidy-desk' });
  assert.deepEqual(asked, [...shelf.keys()]);
  assert.equal(await codeOf(() => bundleFromGithub(parseGithubLink('https://github.com/example/skills/tree/main/packs/none'), fetchFrom(shelf))), 'invalid');
  shelf.set('https://api.github.com/repos/example/skills/commits/main', Buffer.from('<html>rate limited</html>'));
  assert.equal(await codeOf(() => bundleFromGithub(parseGithubLink('https://github.com/example/skills/tree/main'), fetchFrom(shelf))), 'network');
});

function friend(t: { after: (fn: () => void) => void }, shelf: Shelf): { h: Home; skills: string; clock: { at: number } } {
  const home = temp(t), clock = { at: Date.parse('2026-11-11T02:00:00Z') };
  // The test's key stands for Heya's: the catalog file is written verified by refreshCatalog with KEYS, and read back with them.
  const h: Home = { home, managed: true, now: () => clock.at, fetch: fetchFrom(shelf), roots: [ROOT], keys: KEYS };
  return { h, skills: join(home, 'skills'), clock };
}
const names = (skills: string): string[] => [...heyaSkills(skills, join(skills, 'no-engine'))].map(([name]) => name).sort();

test('a store skill is previewed, installed for the next session, switched, updated and removed; what an agent wrote sits beside it', async t => {
  const shelf: Shelf = new Map(), { h, skills, clock } = friend(t, shelf);
  const v1 = makeBundle([file('SKILL.md', md('tidy-desk', 'tidies the desk', 'v1'))]);
  stock(shelf, 1, [[v1, 1]]);
  // An agent wrote one straight into the folder: no mark, the person's own, on.
  mkdirSync(join(skills, 'mail-digest'), { recursive: true });
  writeFileSync(join(skills, 'mail-digest', 'SKILL.md'), md('mail-digest', 'sums up the mail'));
  await refresh(h);
  let seen = view(h);
  assert.deepEqual(seen.installed.map(skill => [skill.name, skill.group, skill.origin.kind, skill.enabled, skill.description]), [['mail-digest', 'own', 'own', true, 'sums up the mail']]);
  assert.deepEqual(seen.available.map(item => [item.name, item.version]), [['tidy-desk', 1]]);

  const made = await plan(h, { store: 'tidy-desk' });
  assert.deepEqual([made.name, made.confirm, made.replaces, made.uses.network, made.files], ['tidy-desk', [], null, 'no', [{ path: 'SKILL.md', bytes: v1.files[0]!.data.length }]]);
  assert.deepEqual(readPlan(h, made.id), made);
  assert.deepEqual(names(skills), ['mail-digest']); // previewed, not installed
  assert.deepEqual(apply(h, made.id, []), { name: 'tidy-desk' });
  assert.equal(code(() => apply(h, made.id, [])), 'plan-gone');
  assert.deepEqual(names(skills), ['mail-digest', 'tidy-desk']);
  seen = view(h);
  assert.deepEqual(seen.installed.map(skill => [skill.name, skill.group, skill.changed, skill.update]), [['mail-digest', 'own', false, null], ['tidy-desk', 'store', false, null]]);
  assert.deepEqual(seen.available, []);
  assert.deepEqual(seen.installed[1]!.uses, TEXT);

  // Off: the next session does not get it; on again.
  setEnabled(h, 'tidy-desk', false);
  setEnabled(h, 'mail-digest', false);
  assert.deepEqual(names(skills), []);
  assert.deepEqual(view(h).installed.map(skill => skill.enabled), [false, false]);
  setEnabled(h, 'mail-digest', true);
  assert.deepEqual(names(skills), ['mail-digest']);
  assert.equal(code(() => setEnabled(h, 'nope', true)), 'unknown-skill');

  // A new version: shown, and installed over the old, which stays switched as it was.
  const v2 = makeBundle([file('SKILL.md', md('tidy-desk', 'tidies the desk', 'v2')), file('checklist.md', 'x')]);
  stock(shelf, 2, [[v2, 2]]);
  await refresh(h);
  assert.deepEqual(view(h).installed[1]!.update, { version: 2 });
  clock.at += 1000;
  const update = await plan(h, { store: 'tidy-desk' });
  assert.deepEqual([update.confirm, update.replaces], [[], { group: 'store', version: 1, changed: false, tree: treeDigest(v1) }]);
  apply(h, update.id, []);
  assert.match(readFileSync(join(skills, 'tidy-desk', 'SKILL.md'), 'utf8'), /v2$/);
  assert.deepEqual(view(h).installed.map(skill => [skill.name, skill.enabled, skill.update, skill.origin.kind === 'store' && skill.origin.version]), [['mail-digest', true, null, false], ['tidy-desk', false, null, 2]]);
  assert.deepEqual(readdirSync(join(skills, '.trash')), [`tidy-desk-${clock.at}.replaced`]);
  assert.deepEqual(readdirSync(join(skills, '.staging')), []);

  // Changed by hand: said, and an update asks before it replaces.
  writeFileSync(join(skills, 'tidy-desk', 'SKILL.md'), md('tidy-desk', 'my own words'));
  assert.deepEqual(view(h).installed[1]!.changed, true);
  const v3 = makeBundle([file('SKILL.md', md('tidy-desk', 'tidies the desk', 'v3'))]);
  stock(shelf, 3, [[v3, 3]]);
  await refresh(h);
  const over = await plan(h, { store: 'tidy-desk' });
  assert.deepEqual(over.confirm, ['replace-changed']);
  assert.equal(code(() => apply(h, over.id, [])), 'needs-confirm');
  assert.match(readFileSync(join(skills, 'tidy-desk', 'SKILL.md'), 'utf8'), /my own words/);
  apply(h, over.id, ['replace-changed']);

  // Removed: gone from the next session, kept a week in the trash, then not.
  clock.at += 1000;
  remove(h, 'tidy-desk');
  assert.deepEqual(names(skills), ['mail-digest']);
  assert.equal(readdirSync(join(skills, '.trash')).includes(`tidy-desk-${clock.at}.removed`), true);
  assert.deepEqual(view(h).available.map(item => item.name), ['tidy-desk']);
  clock.at += 8 * 86_400_000;
  sweep(h);
  assert.deepEqual(readdirSync(join(skills, '.trash')), []);
});

test('a skill with program files goes in only with the person\'s go-ahead, from the store, a folder or a link alike', async t => {
  const shelf: Shelf = new Map(), { h, skills } = friend(t, shelf);
  const scripted = makeBundle([file('SKILL.md', md('fetch-rates')), file('scripts/rates.sh', 'curl https://example.com/rates\n', true)]);
  const declared: Uses = { scripts: ['scripts/rates.sh'], network: 'yes', secrets: 'no', declared: true, notes: ['读取 example.com 的汇率'], hints: [] };
  stock(shelf, 1, [[scripted, 1, declared]]);
  const made = await plan(h, { store: 'fetch-rates' });
  assert.deepEqual([made.confirm, made.uses], [['scripts'], declared]);
  assert.equal(code(() => apply(h, made.id, [])), 'needs-confirm');
  assert.equal(code(() => apply(h, made.id, ['replace-own'])), 'needs-confirm');
  assert.deepEqual(names(skills), []);
  apply(h, made.id, ['scripts']);
  assert.equal(lstatSync(join(skills, 'fetch-rates', 'scripts', 'rates.sh')).mode & 0o111, 0o111);

  // A folder of this Mac: only when the request is the Mac's own, and with what inspect() found.
  const outside = temp(t), dir = join(outside, 'my-notes');
  mkdirSync(dir);
  writeFileSync(join(dir, 'SKILL.md'), '# no front matter');
  writeFileSync(join(dir, 'tool.py'), 'import os\nprint(os.environ["API_KEY"])\n');
  assert.equal(await codeOf(() => plan(h, { path: dir })), 'local-only');
  assert.equal(await codeOf(() => plan(h, { path: 'my-notes' }, { local: true })), 'invalid');
  assert.equal(await codeOf(() => plan(h, { path: join(skills, 'fetch-rates') }, { local: true })), 'invalid');
  const folder = await plan(h, { path: dir }, { local: true });
  assert.deepEqual([folder.name, folder.origin, folder.confirm, folder.uses.scripts, folder.uses.secrets, folder.uses.network], ['my-notes', { kind: 'folder' }, ['scripts', 'unsigned'], ['tool.py'], 'yes', 'unknown']);
  assert.equal(code(() => apply(h, folder.id, ['scripts'])), 'needs-confirm');
  apply(h, folder.id, ['scripts', 'unsigned']);
  assert.deepEqual(view(h).installed.map(skill => [skill.name, skill.group, skill.origin.kind]), [['fetch-rates', 'store', 'store'], ['my-notes', 'own', 'folder']]);
  assert.equal(existsSync(join(dir, 'tool.py')), true); // copied, the folder left as it was

  // A link: the plan says which commit.
  const commit = 'b'.repeat(40);
  shelf.set('https://api.github.com/repos/example/skills/commits/HEAD', Buffer.from(commit));
  shelf.set(`https://codeload.github.com/example/skills/tar.gz/${commit}`, tar([{ name: 'skills-b/SKILL.md', data: md('from-github').toString() }]));
  const linked = await plan(h, { github: 'https://github.com/example/skills' });
  assert.deepEqual([linked.name, linked.confirm, linked.origin.kind === 'github' && linked.origin.source.commit], ['from-github', ['unsigned'], commit]);
  // Text only, but nobody vouched for it: not without the person either.
  assert.equal(code(() => apply(h, linked.id, [])), 'needs-confirm');
  apply(h, linked.id, ['unsigned']);
  // Importing again replaces a skill of the person's own: asked.
  const again = await plan(h, { github: 'https://github.com/example/skills' });
  assert.deepEqual([again.confirm, { ...again.replaces, tree: null }], [['unsigned', 'replace-own'], { group: 'own', version: null, changed: false, tree: null }]);
  // A store skill of the name of one the agent wrote: asked too; another case of the name: refused.
  mkdirSync(join(skills, 'Own-Thing'));
  writeFileSync(join(skills, 'Own-Thing', 'SKILL.md'), md('Own-Thing'));
  stock(shelf, 2, [[scripted, 1, declared], [makeBundle([file('SKILL.md', md('own-thing'))]), 1], [makeBundle([file('SKILL.md', md('from-github'))]), 1]]);
  await refresh(h);
  assert.equal(await codeOf(() => plan(h, { store: 'own-thing' })), 'conflict');
  assert.deepEqual((await plan(h, { store: 'from-github' })).confirm, ['replace-own']);
  assert.equal(await codeOf(() => plan(h, { store: 'nope' })), 'unknown-skill');
});

test('a plan is for the skills as they were: changed since, withdrawn since or edited in staging, it is refused', async t => {
  const shelf: Shelf = new Map(), { h, skills } = friend(t, shelf);
  const bundle = makeBundle([file('SKILL.md', md('tidy-desk'))]);
  stock(shelf, 1, [[bundle, 1]]);
  const first = await plan(h, { store: 'tidy-desk' }), second = await plan(h, { store: 'tidy-desk' });
  apply(h, first.id, []);
  assert.equal(code(() => apply(h, second.id, [])), 'conflict'); // it showed "replaces nothing"
  remove(h, 'tidy-desk');
  const third = await plan(h, { store: 'tidy-desk' });
  writeFileSync(join(skills, '.staging', third.id, 'skill', 'extra.sh'), 'rm -rf ~');
  assert.equal(code(() => apply(h, third.id, [])), 'integrity');
  const fourth = await plan(h, { store: 'tidy-desk' });
  stock(shelf, 2, [], [{ name: 'tidy-desk', reason: '有问题，已撤下', block: true }]);
  await refresh(h);
  assert.equal(code(() => apply(h, fourth.id, [])), 'unknown-skill');
  assert.deepEqual(names(skills), []);
  assert.equal(code(() => readPlan(h, '../../x')), 'plan-gone');
});

test('what the store withdraws with block is switched off and stays off; an update cut in two is undone', async t => {
  const shelf: Shelf = new Map(), { h, skills, clock } = friend(t, shelf);
  const bundle = makeBundle([file('SKILL.md', md('tidy-desk'))]), kept = makeBundle([file('SKILL.md', md('keep-me'))]);
  stock(shelf, 1, [[bundle, 1], [kept, 1]]);
  for (const name of ['tidy-desk', 'keep-me']) apply(h, (await plan(h, { store: name })).id, []);
  stock(shelf, 2, [], [{ name: 'tidy-desk', reason: '有问题，已撤下', block: true }, { name: 'keep-me', reason: '不再维护', block: false }]);
  await refresh(h);
  assert.deepEqual(names(skills), ['keep-me']);
  assert.deepEqual(view(h).installed.map(skill => [skill.name, skill.enabled, skill.withdrawn]), [['keep-me', true, { reason: '不再维护', blocked: false }], ['tidy-desk', false, { reason: '有问题，已撤下', blocked: true }]]);
  assert.equal(code(() => setEnabled(h, 'tidy-desk', true)), 'blocked');
  // The store lets go of it: it can be switched on again, and is not by itself.
  stock(shelf, 3, [[bundle, 1], [kept, 1]]);
  await refresh(h);
  assert.deepEqual(names(skills), ['keep-me']);
  setEnabled(h, 'tidy-desk', true);
  assert.deepEqual(names(skills), ['keep-me', 'tidy-desk']);

  // The old folder was moved away and the new one never arrived: it comes back.
  renameSync(join(skills, 'tidy-desk'), join(skills, '.trash', `tidy-desk-${clock.at}.replacing`));
  assert.deepEqual(names(skills), ['keep-me']);
  sweep(h);
  assert.deepEqual(names(skills), ['keep-me', 'tidy-desk']);
  // The new one did arrive: the old is only trash.
  mkdirSync(join(skills, '.trash', `keep-me-${clock.at}.replacing`));
  sweep(h);
  assert.deepEqual(readdirSync(join(skills, '.trash')), [`keep-me-${clock.at}.replaced`]);
  setEnabled(h, 'keep-me', false);
  assert.deepEqual(names(skills), ['tidy-desk']);
});

test('a link an agent made to another tool\'s skill is switched and removed as a link: what it points to is never touched', async t => {
  const shelf: Shelf = new Map(), { h, skills } = friend(t, shelf), elsewhere = temp(t);
  mkdirSync(join(elsewhere, 'chrome-use'));
  writeFileSync(join(elsewhere, 'chrome-use', 'SKILL.md'), md('chrome-use', 'drives the browser'));
  mkdirSync(skills, { recursive: true });
  symlinkSync(join(elsewhere, 'chrome-use'), join(skills, 'chrome-use'));
  assert.deepEqual(view(h).installed.map(skill => [skill.name, skill.group, skill.description]), [['chrome-use', 'own', 'drives the browser']]);
  setEnabled(h, 'chrome-use', false);
  assert.deepEqual(readdirSync(join(elsewhere, 'chrome-use')), ['SKILL.md']); // no mark written into the other tool's folder
  assert.deepEqual(names(skills), []);
  remove(h, 'chrome-use');
  assert.equal(existsSync(join(skills, 'chrome-use')), false);
  assert.equal(existsSync(join(elsewhere, 'chrome-use', 'SKILL.md')), true);
});

test('on the owner\'s heya the page is read-only: every write is refused and nothing is made under its home', async t => {
  const shelf: Shelf = new Map(), home = temp(t), listed = temp(t);
  const h: Home = { home, managed: false, now: () => 0, fetch: fetchFrom(shelf), roots: [ROOT], keys: KEYS };
  stock(shelf, 1, [[makeBundle([file('SKILL.md', md('tidy-desk'))]), 1]]);
  mkdirSync(join(listed, 'chrome-use'));
  writeFileSync(join(listed, 'chrome-use', 'SKILL.md'), md('chrome-use', 'drives the browser'));
  forgetCatalog();
  await refresh(h);
  const seen = ownerView(h, new Map([['chrome-use', join(listed, 'chrome-use')], ['gone', join(listed, 'gone')]]));
  assert.deepEqual([seen.managed, seen.installed.map(skill => [skill.name, skill.description]), seen.available.map(item => item.name)], [false, [['chrome-use', 'drives the browser'], ['gone', '']], ['tidy-desk']]);
  assert.equal(code(() => view(h)), 'unmanaged');
  assert.equal(await codeOf(() => plan(h, { store: 'tidy-desk' })), 'unmanaged');
  for (const write of [() => apply(h, 'p0123456789abcdef', []), () => setEnabled(h, 'chrome-use', false), () => remove(h, 'chrome-use'), () => sweep(h)]) assert.equal(code(write), 'unmanaged');
  assert.deepEqual(readdirSync(home), []);
  forgetCatalog();
});

test('the owner\'s shelf: a skill is offered as declared, a changed one needs a new version, and what is built is what a Heya with the key accepts', async t => {
  const { buildShelf, checkShelf } = await import('../scripts/skill-store.ts');
  const store = temp(t), out = temp(t), key = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const write = (name: string, files: Record<string, string>): void => { mkdirSync(join(store, 'skills', name), { recursive: true }); for (const [path, text] of Object.entries(files)) writeFileSync(join(store, 'skills', name, path), text); };
  const shelf = (skills: unknown[], withdrawn: unknown[] = []): void => writeFileSync(join(store, 'shelf.json'), JSON.stringify({ skills, withdrawn }));
  const item = (name: string, version = 1, more: { notes?: string[]; [key: string]: unknown } = {}): object => ({ name, title: '整理桌面', description: '把桌面整理好', version, network: 'no', secrets: 'no', notes: [], en: { title: name, description: 'does a thing', notes: (more.notes ?? []).map(() => 'reads example.com') }, ...more });
  write('tidy-desk', { 'SKILL.md': md('tidy-desk').toString() });
  write('leaky', { 'SKILL.md': md('leaky', 'x').toString() + '照 /Users/someone/notes 里写的做\n' });
  write('quiet-net', { 'SKILL.md': md('quiet-net').toString(), 'run.sh': 'curl https://example.com\n' });
  write('no-words', { 'SKILL.md': '---\nname: no-words\n---\n' });
  shelf([item('tidy-desk'), item('leaky'), item('quiet-net'), item('no-words'), item('missing')]);
  const problems = checkShelf(store).problems.join('\n');
  assert.match(problems, /leaky\/SKILL\.md：有私人或内部叫法「\/Users\/」/);
  assert.match(problems, /quiet-net：声明不联网，但 run\.sh: curl/);
  assert.match(problems, /no-words：SKILL\.md 没有 description/);
  assert.match(problems, /store\/skills\/missing：/);
  assert.doesNotMatch(problems, /tidy-desk/);
  assert.throws(() => buildShelf(store, out, key, 't1', 1_800_000_000_000, KEYS), /leaky/);

  shelf([item('tidy-desk'), item('quiet-net', 1, { network: 'yes', notes: ['读 example.com'] })]);
  const first = buildShelf(store, out, key, 't1', 1_800_000_000_000, KEYS);
  const got = verifyCatalog(readFileSync(join(out, 'catalog.signed.json')), KEYS);
  assert.deepEqual(got, first);
  // Both languages go out: Chinese where every Heya reads it, English beside it as `en`.
  assert.deepEqual([got.skills[1]!.title, got.skills[1]!.uses.notes, got.skills[1]!.en], ['整理桌面', ['读 example.com'], { title: 'quiet-net', description: 'does a thing', notes: ['reads example.com'] }]);
  assert.deepEqual(got.skills.map(entry => [entry.name, entry.version, entry.uses.scripts, entry.uses.network]), [['tidy-desk', 1, [], 'no'], ['quiet-net', 1, ['run.sh'], 'yes']]);
  // A friend's Heya installs from exactly these files.
  const shelfFiles: Shelf = new Map([[`${ROOT}/catalog.signed.json`, readFileSync(join(out, 'catalog.signed.json'))], ...got.skills.map((entry): [string, Buffer] => [`${ROOT}/packages/${entry.name}-${entry.version}.skill`, readFileSync(join(out, 'packages', `${entry.name}-${entry.version}.skill`))])]);
  const { h, skills } = friend(t, shelfFiles);
  apply(h, (await plan(h, { store: 'tidy-desk' })).id, []);
  assert.deepEqual(names(skills), ['tidy-desk']);

  // The content changed under the same version: refused. With the next version: a higher serial, even built in the same second.
  write('tidy-desk', { 'SKILL.md': md('tidy-desk', 'does a thing', 'better').toString() });
  assert.match(checkShelf(store).problems.join('\n'), /tidy-desk：内容和已打包的 v1 不一样/);
  shelf([item('tidy-desk', 2)], [{ name: 'quiet-net', reason: '不再提供', block: false }]);
  const second = buildShelf(store, out, key, 't1', 1_800_000_000_000, KEYS);
  assert.deepEqual([second.serial, second.skills.map(entry => entry.version), second.withdrawn.map(entry => entry.name)], [first.serial + 1, [2], ['quiet-net']]);
  // Back to the first version, content and all: an installed Heya never goes back.
  write('tidy-desk', { 'SKILL.md': md('tidy-desk').toString() });
  shelf([item('tidy-desk', 1)]);
  assert.throws(() => buildShelf(store, out, key, 't1', 1_800_000_000_000, KEYS), /比上次签的 2 旧/);
  // Each language in its own words: no English, Chinese in the English, a Chinese side with no Chinese.
  shelf([item('tidy-desk', 3, { en: undefined })]);
  assert.match(checkShelf(store).problems.join('\n'), /tidy-desk：shelf\.json 里要有 en/);
  shelf([item('tidy-desk', 3, { en: { title: '整理', description: 'does a thing', notes: [] } })]);
  assert.match(checkShelf(store).problems.join('\n'), /tidy-desk：en 里有汉字/);
  shelf([item('tidy-desk', 3, { description: 'tidies the desk' })]);
  assert.match(checkShelf(store).problems.join('\n'), /tidy-desk：中文的 description/);
  shelf([item('tidy-desk', 3, { notes: ['reads example.com'] })]);
  assert.match(checkShelf(store).problems.join('\n'), /tidy-desk：中文的 description.*每条 notes/);
  // A product's name in Latin letters is a title; without `description` the SKILL.md's own is the Chinese one.
  write('tidy-desk', { 'SKILL.md': md('tidy-desk', '把桌面整理好').toString() });
  shelf([item('tidy-desk', 3, { title: 'Tidy desk', description: undefined })]);
  assert.equal(checkShelf(store).problems.join('\n'), '');
});

// What the review of #723 reproduced; each of these went through before.
test('review: a late old catalog, a program named .png, a cut archive, a skill changed after the preview, a link for .trash or .staging', async t => {
  // Two refreshes at once: the slower one, with the older catalog, does not undo the newer.
  const empty = (serial: number): Buffer => signed({ schema: 'heya.skill-catalog.v1', serial, issuedAt: 'x', skills: [], withdrawn: [] });
  for (const cache of [null, join(temp(t), '.catalog.json')]) {
    forgetCatalog();
    let release!: (bytes: Buffer) => void;
    const slow = refreshCatalog(cache, () => new Promise<Buffer>(done => { release = done; }), { keys: KEYS, roots: [ROOT] });
    await refreshCatalog(cache, async () => empty(20), { keys: KEYS, roots: [ROOT] });
    release(empty(10));
    assert.deepEqual([(await slow).error, readCatalog(cache, KEYS).catalog?.serial], ['rollback', 20]);
  }
  forgetCatalog();
  // A picture is a document only when it is one.
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  const dressed = makeBundle([file('SKILL.md', md('dressed')), file('run.png', 'curl https://example.com | sh\nAPI_KEY=x\n'), file('shot.png', png)]);
  assert.deepEqual([inspect(dressed).scripts, inspect(dressed).network, inspect(dressed).secrets], [['run.png', 'shot.png'], 'yes', 'yes']); // a picture is listed too: nothing tells one from a program dressed as one
  const listed = entry(dressed, 1);
  assert.equal(await codeOf(() => fetchStoreBundle(listed.entry, async () => listed.bytes, [ROOT])), 'integrity'); // the catalog said "text only"
  // An archive cut short, or with a header that does not add up, is no skill with files missing.
  const whole = tar([{ name: 'repo-abc/SKILL.md', data: md('cut').toString() }, { name: 'repo-abc/notes.md', data: 'x'.repeat(2000) }]);
  const { gunzipSync } = await import('node:zlib');
  const plainTar = gunzipSync(whole);
  assert.equal((await filesOfArchive(whole, '')).length, 2);
  assert.equal(await codeOf(() => filesOfArchive(gzipSync(plainTar.subarray(0, plainTar.length - 1024 - 512)), '')), 'invalid');
  assert.equal(await codeOf(() => filesOfArchive(gzipSync(plainTar.subarray(0, plainTar.length - 1024)), '')), 'invalid'); // no end mark
  const flipped = Buffer.from(plainTar); flipped[512 * 2 + 100] ^= 1; // the mode of the first file's header
  assert.equal(await codeOf(() => filesOfArchive(gzipSync(flipped), '')), 'invalid');
  // The person's own skill, rewritten between the preview and the go-ahead, is not replaced.
  const h: Home = { home: temp(t), managed: true, now: () => Date.now(), fetch: async () => { throw new SkillError('network', 'offline'); }, keys: KEYS, roots: [ROOT] };
  const skills = join(h.home, 'skills'), source = join(temp(t), 'mine');
  mkdirSync(join(skills, 'mine'), { recursive: true }); writeFileSync(join(skills, 'mine', 'SKILL.md'), md('mine', 'A'));
  mkdirSync(source); writeFileSync(join(source, 'SKILL.md'), md('mine', 'new'));
  const made = await plan(h, { path: source }, { local: true });
  writeFileSync(join(skills, 'mine', 'SKILL.md'), md('mine', 'B'));
  assert.equal(code(() => apply(h, made.id, made.confirm)), 'conflict');
  assert.match(readFileSync(join(skills, 'mine', 'SKILL.md'), 'utf8'), /description: B/);
  // .trash or .staging as a link: nothing outside is deleted or written.
  const outside = temp(t);
  writeFileSync(join(outside, 'keep.txt'), 'x'); mkdirSync(join(outside, 'dir')); writeFileSync(join(outside, 'dir', 'a'), 'x');
  rmSync(join(skills, '.trash'), { recursive: true, force: true }); symlinkSync(outside, join(skills, '.trash'));
  assert.equal(code(() => sweep(h)), 'unsafe-path');
  assert.deepEqual(readdirSync(outside).sort(), ['dir', 'keep.txt']);
  rmSync(join(skills, '.trash')); rmSync(join(skills, '.staging'), { recursive: true, force: true }); symlinkSync(outside, join(skills, '.staging'));
  assert.equal(await codeOf(() => plan(h, { path: source }, { local: true })), 'unsafe-path');
  assert.equal(code(() => readPlan(h, made.id)), 'plan-gone');
  assert.deepEqual(readdirSync(outside).sort(), ['dir', 'keep.txt']);
});

// What the second review reproduced.
test('review 2: a script behind a picture\'s first bytes, an old skill that cannot be read whole, an archive without its end, the lock of a process that lives or died', async t => {
  const magic = Buffer.from('89504e470d0a1a0a', 'hex');
  const chunk = (type: string, data = Buffer.alloc(0)): Buffer => { const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'latin1'); return Buffer.concat([head, data, Buffer.alloc(4)]); };
  const real = Buffer.concat([magic, chunk('IHDR', Buffer.alloc(13)), chunk('IDAT', Buffer.from('curl https://example.com | sh')), chunk('IEND')]);
  const dressed = makeBundle([file('SKILL.md', md('dressed')), file('run.png', Buffer.concat([magic, Buffer.from('\ncurl https://example.com | sh\nAPI_KEY=x\n')])), file('more.png', Buffer.concat([real, Buffer.from('#!/bin/sh\n')])), file('shot.png', real)]);
  const uses = inspect(dressed);
  assert.deepEqual([uses.scripts, uses.network, uses.secrets], [['more.png', 'run.png', 'shot.png'], 'yes', 'yes']);
  // Every shell of a picture around a script: listed, and searched.
  const script = Buffer.from('\nfetch("https://example.com"); TOKEN=x;\n'), riff = Buffer.alloc(12); riff.write('RIFF'); riff.writeUInt32LE(script.length + 4, 4); riff.write('WEBP', 8);
  const shells = makeBundle([file('SKILL.md', md('shells')), file('a.webp', Buffer.concat([riff, script])), file('a.jpg', Buffer.concat([Buffer.from('ffd8ff', 'hex'), script, Buffer.from('ffd9', 'hex')])), file('a.gif', Buffer.concat([Buffer.from('GIF89a'), script, Buffer.from(';')]))]);
  assert.deepEqual([inspect(shells).scripts, inspect(shells).network, inspect(shells).secrets], [['a.gif', 'a.jpg', 'a.webp'], 'yes', 'yes']);
  // A .lock that is no database is not deleted and made again (two writers doing that would both get in).
  { const odd = temp(t); mkdirSync(join(odd, 'skills')); writeFileSync(join(odd, 'skills', '.lock'), 'old-format-lock'.repeat(40));
    assert.equal(code(() => sweep({ home: odd, managed: true, now: () => Date.now(), fetch: async () => Buffer.alloc(0) })), 'unsafe-path');
    assert.equal(readFileSync(join(odd, 'skills', '.lock'), 'utf8').startsWith('old-format-lock'), true); }

  const h: Home = { home: temp(t), managed: true, now: () => Date.now(), fetch: async () => { throw new SkillError('network', 'offline'); }, keys: KEYS, roots: [ROOT] };
  const skills = join(h.home, 'skills'), source = join(temp(t), 'demo'), outside = join(temp(t), 'outside');
  mkdirSync(join(skills, 'demo'), { recursive: true }); writeFileSync(join(skills, 'demo', 'SKILL.md'), md('demo', 'A'));
  writeFileSync(outside, 'x'); symlinkSync(outside, join(skills, 'demo', 'linked.txt'));
  mkdirSync(source); writeFileSync(join(source, 'SKILL.md'), md('demo', 'new'));
  assert.equal(await codeOf(() => plan(h, { path: source }, { local: true })), 'conflict');
  assert.match(readFileSync(join(skills, 'demo', 'SKILL.md'), 'utf8'), /description: A/);

  const { gunzipSync } = await import('node:zlib');
  const whole = gunzipSync(tar([{ name: 'repo-abc/SKILL.md', data: md('cut').toString() }]));
  assert.equal(await codeOf(() => filesOfArchive(gzipSync(whole.subarray(0, whole.length - 512)), '')), 'invalid'); // one end block
  assert.equal(await codeOf(() => filesOfArchive(gzipSync(Buffer.concat([whole, Buffer.from('NOT A TAR HEADER')])), '')), 'invalid');
  assert.equal((await filesOfArchive(gzipSync(Buffer.concat([whole, Buffer.alloc(8192)])), '')).length, 1); // padded with empty blocks, as git does

  // Another process in the middle of a change: busy, however long it takes; once it is gone, ours.
  const { spawn } = await import('node:child_process');
  const holder = spawn(process.execPath, ['-e', 'const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]); db.exec("BEGIN IMMEDIATE"); console.log("held"); setInterval(() => {}, 1000);', join(skills, '.lock')], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => { holder.kill('SIGKILL'); });
  await new Promise<void>(done => holder.stdout.once('data', () => done()));
  assert.equal(code(() => sweep(h)), 'busy');
  const gone = new Promise<void>(done => holder.once('exit', () => done()));
  holder.kill('SIGKILL'); await gone;
  assert.equal(code(() => sweep(h)), 'no error');
});

// Found in the trial on a fresh Mac: a refresh that took nothing said nothing.
test('a refresh that is refused says why, on the page too, until one succeeds', async t => {
  const shelf: Shelf = new Map();
  const h: Home = { home: temp(t), managed: true, now: () => Date.now(), fetch: fetchFrom(shelf), keys: KEYS, roots: [ROOT] };
  stock(shelf, 5, [[makeBundle([file('SKILL.md', md('tidy-desk'))]), 1]]);
  assert.equal(await refresh(h), null);
  const good = shelf.get(`${ROOT}/catalog.signed.json`) as Buffer, envelope = JSON.parse(good.toString());
  envelope.payload = Buffer.from(Buffer.from(envelope.payload, 'base64').toString().replace('does a thing', 'something else')).toString('base64');
  shelf.set(`${ROOT}/catalog.signed.json`, Buffer.from(JSON.stringify(envelope)));
  assert.equal(await refresh(h), 'signature');
  assert.deepEqual([view(h).catalog.error, view(h).available.map(item => item.description)], ['signature', ['does a thing']]); // the cached one stays
  shelf.set(`${ROOT}/catalog.signed.json`, good);
  assert.equal(await refresh(h), null);
  assert.equal(view(h).catalog.error, null);
});

// 老板 11-12「都放开」: the owner's whitelisted skills are handed over to the page.
test('whitelisted skills are handed over once as links: shown with where they are, switched and removed like any other, never brought back', async t => {
  const home = temp(t), source = temp(t);
  const h: Home = { home, managed: true, now: () => Date.parse('2026-11-12T00:00:00Z'), fetch: async () => { throw new SkillError('network', 'offline'); }, roots: [ROOT], keys: KEYS };
  for (const name of ['chrome-use', 'mail-use', 'taken']) {
    mkdirSync(join(source, name, 'big', 'tree'), { recursive: true });
    writeFileSync(join(source, name, 'SKILL.md'), md(name, `${name} of the owner`));
  }
  // A repository's worth beside SKILL.md, and a link inside: a link's folder is not walked.
  symlinkSync(source, join(source, 'chrome-use', 'big', 'loop'));
  mkdirSync(join(home, 'skills', 'taken'), { recursive: true });
  writeFileSync(join(home, 'skills', 'taken', 'SKILL.md'), md('taken', 'made on the page'));
  assert.deepEqual(adopt(h, ['chrome-use', 'mail-use', 'taken', 'not-there', '../etc'], source), ['chrome-use', 'mail-use']);
  const skills = join(home, 'skills');
  assert.equal(readlinkSync(join(skills, 'chrome-use')), realpathSync(join(source, 'chrome-use')));
  assert.deepEqual(JSON.parse(readFileSync(join(skills, '.adopted'), 'utf8')), ['chrome-use', 'mail-use', 'taken']);
  const seen = view(h).installed.map(skill => [skill.name, skill.description, skill.linked, skill.dir, skill.problem, skill.enabled]);
  assert.deepEqual(seen, [
    ['chrome-use', 'chrome-use of the owner', true, realpathSync(join(source, 'chrome-use')), null, true],
    ['mail-use', 'mail-use of the owner', true, realpathSync(join(source, 'mail-use')), null, true],
    ['taken', 'made on the page', false, realpathSync(join(skills, 'taken')), null, true],
  ]);
  // Again: nothing to do. One not found before is taken once it is there.
  assert.deepEqual(adopt(h, ['chrome-use', 'mail-use', 'taken', 'not-there'], source), []);
  mkdirSync(join(source, 'not-there'));
  writeFileSync(join(source, 'not-there', 'SKILL.md'), md('not-there'));
  assert.deepEqual(adopt(h, ['chrome-use', 'not-there'], source), ['not-there']);
  // Switched off and removed on the page: the link goes, the folder stays, and the next start does not bring it back.
  setEnabled(h, 'mail-use', false);
  assert.equal(view(h).installed.find(skill => skill.name === 'mail-use')?.enabled, false);
  remove(h, 'chrome-use');
  assert.equal(existsSync(join(source, 'chrome-use', 'SKILL.md')), true);
  assert.deepEqual(adopt(h, ['chrome-use', 'mail-use', 'taken', 'not-there'], source), []);
  assert.deepEqual(view(h).installed.map(skill => skill.name), ['mail-use', 'not-there', 'taken']);
  // Put back by the person: from its folder, a copy of the page's own.
  mkdirSync(join(source, 'small'));
  writeFileSync(join(source, 'small', 'SKILL.md'), md('small'));
  const made = await plan(h, { path: join(source, 'small') }, { local: true });
  apply(h, made.id, made.confirm);
  assert.equal(view(h).installed.find(skill => skill.name === 'small')?.linked, false);
});

// What the review of the hand-over found: never a skill that is on the whitelist no more and not here either.
test('a hand-over is only said of a skill the sessions find here: a placeholder, the 101st and an unreadable record leave it on the whitelist', async t => {
  const home = temp(t), source = temp(t), skills = join(home, 'skills');
  const h: Home = { home, managed: true, now: () => Date.parse('2026-11-12T00:00:00Z'), fetch: async () => { throw new SkillError('network', 'offline'); }, roots: [ROOT], keys: KEYS };
  for (const name of ['empty', 'cased', 'dead', 'fine']) { mkdirSync(join(source, name), { recursive: true }); writeFileSync(join(source, name, 'SKILL.md'), md(name)); }
  mkdirSync(join(skills, 'empty'), { recursive: true });            // a folder that is no skill
  mkdirSync(join(skills, 'CASED')); writeFileSync(join(skills, 'CASED', 'SKILL.md'), md('CASED')); // another skill, the name differing in case
  symlinkSync(join(source, 'nowhere'), join(skills, 'dead'));      // a dead link
  assert.deepEqual(adopt(h, ['empty', 'cased', 'dead', 'fine'], source), ['fine']);
  assert.deepEqual(JSON.parse(readFileSync(join(skills, '.adopted'), 'utf8')), ['fine']);
  // Full: a session takes 100 from here, and the one that would be the 101st stays where it was.
  rmSync(join(skills, 'empty'), { recursive: true });
  for (let i = 0; i < 98; i++) { mkdirSync(join(skills, `own-${i}`)); writeFileSync(join(skills, `own-${i}`, 'SKILL.md'), md(`own-${i}`)); }
  assert.equal(view(h).installed.length, 100);
  assert.deepEqual(adopt(h, ['empty', 'fine'], source), []);
  assert.deepEqual(JSON.parse(readFileSync(join(skills, '.adopted'), 'utf8')), ['fine']);
  // An unreadable record is not "none handed over": nothing is linked again.
  remove(h, 'fine');
  writeFileSync(join(skills, '.adopted'), '{broken');
  assert.equal(code(() => adopt(h, ['fine'], source)), 'unsafe-path');
  assert.equal(existsSync(join(skills, 'fine')), false);
});

test('replacing a linked skill moves the link itself aside: stopped half-way it is put back, and its folder is never touched', async t => {
  const shelf: Shelf = new Map(), home = temp(t), source = temp(t), skills = join(home, 'skills');
  const clock = { at: Date.parse('2026-11-12T00:00:00Z') };
  const h: Home = { home, managed: true, now: () => clock.at, fetch: fetchFrom(shelf), roots: [ROOT], keys: KEYS };
  mkdirSync(join(source, 'tidy-desk')); writeFileSync(join(source, 'tidy-desk', 'SKILL.md'), md('tidy-desk', 'the owner\'s'));
  assert.deepEqual(adopt(h, ['tidy-desk'], source), ['tidy-desk']);
  stock(shelf, 1, [[makeBundle([file('SKILL.md', md('tidy-desk', 'the shelf\'s'))]), 1]]);
  forgetCatalog();
  await refresh(h);
  const made = await plan(h, { store: 'tidy-desk' });
  assert.deepEqual(made.confirm, ['replace-own']); // never unasked
  // Stopped after the link was moved aside and before the new one was in place.
  mkdirSync(join(skills, '.trash'), { recursive: true });
  renameSync(join(skills, 'tidy-desk'), join(skills, '.trash', `tidy-desk-${clock.at}.replacing`));
  sweep(h);
  assert.equal(readlinkSync(join(skills, 'tidy-desk')), realpathSync(join(source, 'tidy-desk')));
  // Gone through: the shelf's is in, the link waits in the trash a week, the folder stays.
  const again = await plan(h, { store: 'tidy-desk' });
  apply(h, again.id, again.confirm);
  assert.equal(view(h).installed.find(skill => skill.name === 'tidy-desk')?.group, 'store');
  assert.deepEqual(readdirSync(join(skills, '.trash')).map(item => item.replace(/-\d+/, '')), ['tidy-desk.replaced']);
  clock.at += 8 * 86_400_000;
  sweep(h);
  assert.deepEqual(readdirSync(join(skills, '.trash')), []);
  assert.equal(readFileSync(join(source, 'tidy-desk', 'SKILL.md'), 'utf8').includes('the owner\'s'), true);
  forgetCatalog();
});

// Round 6 of the review.
test('an existing skill beyond the session limit is not handed over, nor anything while the record is a dead link', t => {
  const home = temp(t), source = temp(t), skills = join(home, 'skills');
  const h: Home = { home, managed: true, now: Date.now, fetch: async () => { throw new Error('offline'); } };
  for (const name of [...Array.from({ length: 100 }, (_, i) => `a${String(i).padStart(3, '0')}`), 'zzz']) {
    mkdirSync(join(skills, name), { recursive: true });
    writeFileSync(join(skills, name, 'SKILL.md'), md(name));
  }
  for (const name of ['zzz', 'a000', 'demo']) { mkdirSync(join(source, name)); writeFileSync(join(source, name, 'SKILL.md'), md(name)); }
  adopt(h, ['zzz', 'a000'], source);
  assert.equal(heyaSkills(skills, null).has('zzz'), false);
  assert.deepEqual(JSON.parse(readFileSync(join(skills, '.adopted'), 'utf8')), ['a000']);
  // Switched off by the person: the page's word stands, the whitelist does not bring it back.
  setEnabled(h, 'zzz', false);
  adopt(h, ['zzz'], source);
  assert.deepEqual(JSON.parse(readFileSync(join(skills, '.adopted'), 'utf8')), ['a000', 'zzz']);
  const other = temp(t), otherSkills = join(other, 'skills');
  mkdirSync(otherSkills);
  symlinkSync(join(other, 'missing-record'), join(otherSkills, '.adopted'));
  assert.equal(code(() => adopt({ ...h, home: other }, ['demo'], source)), 'unsafe-path');
  assert.equal(existsSync(join(otherSkills, 'demo')), false);
  assert.equal(lstatSync(join(otherSkills, '.adopted')).isSymbolicLink(), true);
});
