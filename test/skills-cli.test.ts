// `heya skills` and the App's /api/skills: the two doors to src/skills/home.ts. A
// skill with program files is never installed by `add`; the `apply … --confirm` it asks
// for is the one command the guard holds for the person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heyaSkills } from '../src/agent/skills.ts';
import { SETTINGS, settingsGuardRules } from '../src/settings/items.ts';
import { SkillError, encodePackage, makeBundle, type Bundle, type Uses } from '../src/skills/bundle.ts';
import { SIGNED_PREFIX, forgetCatalog, verifyCatalog, type Catalog, type Fetch } from '../src/skills/catalog.ts';
import { skillsCli } from '../src/skills/cli.ts';
import type { Home } from '../src/skills/home.ts';
import { SKILL_ROUTE_NAMES, skillsRequest, skillsRoute, whitelisted, type SkillsApi } from '../src/channels/app/skill-routes.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';

const pair = generateKeyPairSync('ed25519');
const KEYS = new Map([['t1', pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64')]]);
const ROOT = 'https://store.example.com/skills/v1';
const md = (name: string, description = 'does a thing'): Buffer => Buffer.from(`---\nname: ${name}\ndescription: ${description}\n---\n`);
const TEXT: Uses = { scripts: [], network: 'no', secrets: 'no', declared: true, notes: [], hints: [] };
function stock(shelf: Map<string, Buffer>, serial: number, bundles: [Bundle, number, Uses?][]): void {
  const skills = bundles.map(([bundle, version, uses]) => {
    const bytes = encodePackage(bundle);
    shelf.set(`${ROOT}/packages/${bundle.name}-${version}.skill`, bytes);
    return { name: bundle.name, title: bundle.name, description: bundle.description, version, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, uses: uses ?? TEXT, minApi: 1 };
  });
  const catalog: Catalog = { schema: 'heya.skill-catalog.v1', serial, issuedAt: '2026-11-11T00:00:00Z', skills, withdrawn: [] };
  const payload = Buffer.from(JSON.stringify(catalog));
  shelf.set(`${ROOT}/catalog.signed.json`, Buffer.from(JSON.stringify({ schema: 'heya.signed.v1', keyId: 't1', payload: payload.toString('base64'), signature: sign(null, Buffer.concat([SIGNED_PREFIX, payload]), pair.privateKey).toString('base64') })));
}
const fetchFrom = (shelf: Map<string, Buffer>): Fetch => async ({ url }) => { const have = shelf.get(url.href); if (!have) throw new SkillError('network', 'not there'); return have; };
const temp = (t: { after: (fn: () => void) => void }): string => { const dir = mkdtempSync(join(tmpdir(), 'heya-skill-cli-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const names = (home: string): string[] => [...heyaSkills(join(home, 'skills'), join(home, 'none'))].map(([name]) => name).sort();
const scripted = makeBundle([{ path: 'SKILL.md', exec: false, data: md('fetch-rates', 'reads the rates') }, { path: 'scripts/rates.sh', exec: true, data: Buffer.from('curl https://example.com\n') }]);
const SCRIPTED: Uses = { scripts: ['scripts/rates.sh'], network: 'yes', secrets: 'no', declared: true, notes: ['读取 example.com 的汇率'], hints: [] };

test('heya skills: a text skill is installed by add; one with program files waits for apply --confirm, which the guard holds', async t => {
  const home = temp(t), shelf = new Map<string, Buffer>();
  stock(shelf, 1, [[makeBundle([{ path: 'SKILL.md', exec: false, data: md('tidy-desk', 'tidies the desk') }]), 1], [scripted, 1, SCRIPTED]]);
  const out: string[] = [], err: string[] = [];
  const run = (...args: string[]): Promise<number> => { out.length = 0; err.length = 0; return skillsCli(home, args, { out: line => out.push(line), err: line => err.push(line) }, { managed: true, fetch: fetchFrom(shelf), roots: [ROOT], keys: KEYS, cwd: home }); };
  assert.equal(await run('add', 'tidy-desk'), 0);
  assert.match(out.join('\n'), /内容：只有说明文件[\s\S]*使用时联网：不会[\s\S]*已安装 tidy-desk，下一个新任务起可用/);
  assert.deepEqual(names(home), ['tidy-desk']);

  assert.equal(await run('add', 'fetch-rates'), 0);
  const said = out.join('\n'), command = /heya skills apply (p[0-9a-f]{16}) --confirm scripts$/m.exec(said);
  assert.match(said, /带程序文件 scripts\/rates\.sh[\s\S]*使用时联网：会[\s\S]*发布者说明：读取 example\.com 的汇率[\s\S]*还没有安装：带程序文件，要用户点头/);
  assert.ok(command);
  assert.deepEqual(names(home), ['tidy-desk']);
  // Without the word it is refused; the command with it is the one a rule holds for the person.
  assert.equal(await run('apply', command[1]!), 1);
  assert.match(err.join('\n'), /needs-confirm/);
  const rules = settingsGuardRules().filter(rule => rule.id.startsWith('setting:skills.'));
  const held = (line: string): boolean => rules.some(rule => new RegExp(rule.command).test(line));
  assert.equal(held(command[0]), true);
  for (const line of ['heya skills add fetch-rates', `heya skills apply ${command[1]}`, 'heya skills off tidy-desk', 'heya skills remove tidy-desk', 'heya skills update --all', 'heya skills']) assert.equal(held(line), false, line);
  assert.equal(await run('apply', command[1]!, '--confirm', 'scripts'), 0);
  assert.deepEqual(names(home), ['fetch-rates', 'tidy-desk']);

  assert.equal(await run('off', 'tidy-desk'), 0);
  assert.deepEqual(names(home), ['fetch-rates']);
  assert.equal(await run(), 0);
  assert.match(out.join('\n'), /自己加的（0）\n从商店装的（2）\n  开  fetch-rates（商店 v1）：reads the rates\n  关  tidy-desk（商店 v1）：tidies the desk\n可安装（0）/);
  assert.equal(await run('--json'), 0);
  assert.deepEqual(JSON.parse(out[0]!).installed.map((skill: { name: string; enabled: boolean }) => [skill.name, skill.enabled]), [['fetch-rates', true], ['tidy-desk', false]]);
  // A folder, by a path relative to where the command runs.
  mkdirSync(join(home, 'mine'));
  writeFileSync(join(home, 'mine', 'SKILL.md'), md('mine'));
  assert.equal(await run('add', './mine'), 0);
  const mine = /heya skills apply (p[0-9a-f]{16}) --confirm unsigned$/m.exec(out.join('\n'));
  assert.ok(mine); // not from the store: the person's go-ahead even for text
  assert.deepEqual(names(home), ['fetch-rates']);
  assert.equal(await run('apply', mine[1]!, '--confirm', 'unsigned'), 0);
  assert.equal(await run('remove', 'mine'), 0);
  assert.equal(await run('update'), 0);
  assert.deepEqual(out, ['没有要更新的。']);
  assert.equal(await run('remove', 'nope'), 1);
  assert.match(err.join('\n'), /没有这个技能/);
  assert.equal(await run('apply', 'x', '--confirm', 'everything'), 2);
  assert.equal(await run('frobnicate'), 2);
  // Every write route of the page is some item's, and every item has a command.
  const routes = new Set(SETTINGS.flatMap(item => item.routes ?? []));
  for (const name of SKILL_ROUTE_NAMES.filter(route => route.startsWith('POST'))) assert.equal(routes.has(name), true, name);
});

test('heya skills on the owner\'s heya changes nothing and says why', async t => {
  const home = temp(t), err: string[] = [];
  const code = await skillsCli(home, ['add', 'tidy-desk'], { out: () => {}, err: line => err.push(line) }, { managed: false, fetch: async () => { throw new SkillError('network', 'x'); } });
  assert.equal(code, 1);
  assert.match(err.join('\n'), /由现有配置管理/);
  assert.equal(existsSync(join(home, 'skills')), false);
  forgetCatalog();
});

type Answer = { status: number; body: unknown };
async function call(api: SkillsApi | undefined, method: string, pathname: string, body: unknown, local = true, changed: () => void = () => {}): Promise<Answer> {
  const answer: Answer = { status: 0, body: null };
  const request = { method, pathname, body: body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body)) } as unknown as AppRequest;
  const response = { json: (status: number, value: unknown) => { answer.status = status; answer.body = value; }, error: (status: number, error: string) => { answer.status = status; answer.body = { error }; } } as unknown as AppResponse;
  await skillsRequest(api, request, response, local, changed);
  return answer;
}

test('/api/skills: the page plans, confirms and applies; a folder only from this Mac; errors are codes, never paths', async t => {
  const home = temp(t), shelf = new Map<string, Buffer>();
  stock(shelf, 1, [[scripted, 1, SCRIPTED]]);
  const h: Home = { home, managed: true, now: () => Date.parse('2026-11-11T02:00:00Z'), fetch: fetchFrom(shelf), roots: [ROOT], keys: KEYS };
  const api: SkillsApi = { home: h, whitelist: () => new Map() };
  let changes = 0;
  const changed = (): void => { changes++; };
  assert.equal(skillsRoute('GET', '/api/skills'), true);
  assert.equal(skillsRoute('DELETE', '/api/skills'), false);
  assert.equal((await call(undefined, 'GET', '/api/skills', undefined)).status, 404);
  assert.equal((await call(api, 'POST', '/api/skills/refresh', undefined, true, changed)).status, 200);
  const seen = await call(api, 'GET', '/api/skills', undefined);
  assert.deepEqual([(seen.body as { managed: boolean }).managed, (seen.body as { available: { name: string }[] }).available.map(item => item.name)], [true, ['fetch-rates']]);

  const planned = await call(api, 'POST', '/api/skills/plan', { from: { store: 'fetch-rates' } });
  const made = planned.body as { id: string; confirm: string[] };
  assert.deepEqual([planned.status, made.confirm], [200, ['scripts']]);
  assert.deepEqual(await call(api, 'POST', '/api/skills/apply', { id: made.id }), { status: 409, body: { error: 'needs-confirm' } });
  assert.deepEqual(await call(api, 'POST', '/api/skills/apply', { id: made.id, confirmed: ['scripts'] }, true, changed), { status: 200, body: { name: 'fetch-rates' } });
  // update: only what was installed from the store; the plan says what it replaces.
  const again = await call(api, 'POST', '/api/skills/plan', { update: 'fetch-rates' });
  assert.deepEqual([again.status, { ...(again.body as { replaces: object }).replaces, tree: null }], [200, { group: 'store', version: 1, changed: false, tree: null }]);
  assert.deepEqual(await call(api, 'POST', '/api/skills/plan', { update: 'nope' }), { status: 404, body: { error: 'unknown-skill' } });
  assert.deepEqual(await call(api, 'POST', '/api/skills/set', { name: 'fetch-rates', enabled: false }, true, changed), { status: 200, body: { ok: true } });
  assert.deepEqual(names(home), []);
  assert.deepEqual(await call(api, 'POST', '/api/skills/remove', { name: 'fetch-rates' }, true, changed), { status: 200, body: { ok: true } });
  assert.equal(changes, 4);

  const folder = join(temp(t), 'my-notes');
  mkdirSync(folder);
  writeFileSync(join(folder, 'SKILL.md'), md('my-notes'));
  assert.deepEqual(await call(api, 'POST', '/api/skills/plan', { from: { path: folder } }, false), { status: 403, body: { error: 'local-only' } });
  assert.equal((await call(api, 'POST', '/api/skills/plan', { from: { path: folder } }, true)).status, 200);
  assert.deepEqual(await call(api, 'POST', '/api/skills/plan', { from: { path: join(folder, 'gone') } }, true), { status: 400, body: { error: 'invalid' } });
  for (const [path, body] of [['/api/skills/plan', { from: { store: 'a', path: '/b' } }], ['/api/skills/plan', { from: 'fetch-rates' }], ['/api/skills/plan', { from: { store: 'x' }, extra: 1 }], ['/api/skills/apply', { id: 7 }],
    ['/api/skills/apply', { id: made.id, confirmed: ['anything'] }], ['/api/skills/set', { name: 'x' }], ['/api/skills/set', { name: 'x', enabled: 'yes' }], ['/api/skills/remove', {}], ['/api/skills/refresh', { x: 1 }]] as const)
    assert.deepEqual(await call(api, 'POST', path, body), { status: 400, body: { error: 'invalid' } }, JSON.stringify(body));
  assert.deepEqual(await call(api, 'POST', '/api/skills/apply', { id: 'p0000000000000000' }), { status: 404, body: { error: 'plan-gone' } });
  assert.deepEqual(await call(api, 'POST', '/api/skills/plan', { from: { store: 'nope' } }), { status: 404, body: { error: 'unknown-skill' } });
  assert.deepEqual(await call(api, 'POST', '/api/skills/plan', { from: { github: 'https://example.com/a/b' } }), { status: 400, body: { error: 'invalid' } });

  // The owner's heya: the whitelist and the shelf to read, no write.
  const listed = temp(t);
  mkdirSync(join(listed, 'chrome-use'));
  writeFileSync(join(listed, 'chrome-use', 'SKILL.md'), md('chrome-use', 'drives the browser'));
  forgetCatalog();
  const ownerHome = temp(t), owner: SkillsApi = { home: { ...h, home: ownerHome, managed: false }, whitelist: () => whitelisted(['chrome-use', 'not-installed'], listed) };
  const read = await call(owner, 'POST', '/api/skills/refresh', undefined);
  assert.deepEqual([(read.body as { managed: boolean }).managed, (read.body as { installed: { name: string }[] }).installed.map(skill => skill.name), (read.body as { available: { name: string }[] }).available.map(item => item.name)], [false, ['chrome-use'], ['fetch-rates']]);
  for (const [path, body] of [['/api/skills/plan', { from: { store: 'fetch-rates' } }], ['/api/skills/apply', { id: 'p0000000000000000' }], ['/api/skills/set', { name: 'chrome-use', enabled: false }], ['/api/skills/remove', { name: 'chrome-use' }]] as const)
    assert.deepEqual(await call(owner, 'POST', path, body), { status: 403, body: { error: 'unmanaged' } }, path);
  assert.equal(existsSync(join(ownerHome, 'skills')), false);
  forgetCatalog();
});

test('/api/skills in English: the store\'s skills say their `en`; a skill with none, and the person\'s own, say what they said', async t => {
  const { setLang, lang } = await import('../src/l10n/index.ts');
  const was = lang();
  t.after(() => { setLang(was); forgetCatalog(); });
  const home = temp(t), shelf = new Map<string, Buffer>();
  const both = makeBundle([{ path: 'SKILL.md', exec: false, data: md('tidy-desk', '把桌面整理好') }]), plain = makeBundle([{ path: 'SKILL.md', exec: false, data: md('old-notes', '旧的说明') }]);
  stock(shelf, 1, [[both, 1, { ...TEXT, notes: ['只有说明文字'] }], [plain, 1]]);
  // The catalog as the owner's build signs it: `en` beside the Chinese, on one entry only.
  const envelope = JSON.parse(shelf.get(`${ROOT}/catalog.signed.json`)!.toString()) as { payload: string };
  const catalog = JSON.parse(Buffer.from(envelope.payload, 'base64').toString()) as Catalog;
  catalog.skills[0] = { ...catalog.skills[0]!, title: '整理桌面', en: { title: 'Tidy Desk', description: 'Tidies the desk', notes: ['Instructions only'] } };
  const payload = Buffer.from(JSON.stringify(catalog));
  shelf.set(`${ROOT}/catalog.signed.json`, Buffer.from(JSON.stringify({ schema: 'heya.signed.v1', keyId: 't1', payload: payload.toString('base64'), signature: sign(null, Buffer.concat([SIGNED_PREFIX, payload]), pair.privateKey).toString('base64') })));
  const h: Home = { home, managed: true, now: () => Date.parse('2026-11-11T02:00:00Z'), fetch: fetchFrom(shelf), roots: [ROOT], keys: KEYS };
  const api: SkillsApi = { home: h, whitelist: () => new Map() };
  type Row = { name: string; title: string | null; description: string; uses: Uses; en?: unknown };
  const rows = (answer: Answer, key: 'available' | 'installed'): unknown[] => (answer.body as Record<string, Row[]>)[key]!.map(row => [row.name, row.title, row.description, row.uses.notes, 'en' in row]);

  setLang('zh-Hans');
  assert.equal((await call(api, 'POST', '/api/skills/refresh', undefined)).status, 200);
  assert.deepEqual(rows(await call(api, 'GET', '/api/skills', undefined), 'available'), [['tidy-desk', '整理桌面', '把桌面整理好', ['只有说明文字'], false], ['old-notes', 'old-notes', '旧的说明', [], false]]);
  setLang('en');
  assert.deepEqual(rows(await call(api, 'GET', '/api/skills', undefined), 'available'), [['tidy-desk', 'Tidy Desk', 'Tidies the desk', ['Instructions only'], false], ['old-notes', 'old-notes', '旧的说明', [], false]]);
  const planned = (await call(api, 'POST', '/api/skills/plan', { from: { store: 'tidy-desk' } })).body as { id: string; description: string; uses: Uses };
  assert.deepEqual([planned.description, planned.uses.notes], ['Tidies the desk', ['Instructions only']]);
  assert.equal((await call(api, 'POST', '/api/skills/apply', { id: planned.id })).status, 200);
  assert.deepEqual(rows(await call(api, 'GET', '/api/skills', undefined), 'installed'), [['tidy-desk', 'Tidy Desk', 'Tidies the desk', ['Instructions only'], false]]);
  // On disk and for a session it is what was published: the page's language changes nothing there.
  assert.match(readFileSync(join(home, 'skills', 'tidy-desk', 'SKILL.md'), 'utf8'), /把桌面整理好/);
  setLang('zh-Hans');
  assert.deepEqual(rows(await call(api, 'GET', '/api/skills', undefined), 'installed'), [['tidy-desk', '整理桌面', '把桌面整理好', ['只有说明文字'], false]]);

  // codex-sol 第七轮：the store moves on to v2 while v1 stays installed. The English of v2 describes
  // what is not running here: the installed one says its own SKILL.md, under the shelf's name.
  setLang('en');
  const next = makeBundle([{ path: 'SKILL.md', exec: false, data: md('tidy-desk', '把桌面和抽屉都整理好') }]);
  stock(shelf, 2, [[next, 2, { ...TEXT, notes: ['只有说明文字'] }]]);
  const newer = JSON.parse(Buffer.from((JSON.parse(shelf.get(`${ROOT}/catalog.signed.json`)!.toString()) as { payload: string }).payload, 'base64').toString()) as Catalog;
  newer.skills[0] = { ...newer.skills[0]!, title: '整理桌面', en: { title: 'Tidy Desk', description: 'Tidies the desk and the drawers', notes: ['Instructions only, v2'] } };
  const sealed = Buffer.from(JSON.stringify(newer));
  shelf.set(`${ROOT}/catalog.signed.json`, Buffer.from(JSON.stringify({ schema: 'heya.signed.v1', keyId: 't1', payload: sealed.toString('base64'), signature: sign(null, Buffer.concat([SIGNED_PREFIX, sealed]), pair.privateKey).toString('base64') })));
  assert.equal((await call(api, 'POST', '/api/skills/refresh', undefined)).status, 200);
  assert.deepEqual(rows(await call(api, 'GET', '/api/skills', undefined), 'installed'), [['tidy-desk', 'Tidy Desk', '把桌面整理好', ['只有说明文字'], false]]);
  // The update's preview is v2's, and once applied the installed one says v2's English.
  const update = (await call(api, 'POST', '/api/skills/plan', { update: 'tidy-desk' })).body as { id: string; description: string };
  assert.equal(update.description, 'Tidies the desk and the drawers');
  assert.equal((await call(api, 'POST', '/api/skills/apply', { id: update.id })).status, 200);
  assert.deepEqual(rows(await call(api, 'GET', '/api/skills', undefined), 'installed'), [['tidy-desk', 'Tidy Desk', 'Tidies the desk and the drawers', ['Instructions only, v2'], false]]);
  // Changed on this Mac: what the person wrote is what the page says, not the store's sentence.
  writeFileSync(join(home, 'skills', 'tidy-desk', 'SKILL.md'), md('tidy-desk', 'my own way'));
  assert.deepEqual(rows(await call(api, 'GET', '/api/skills', undefined), 'installed').map(row => (row as unknown[]).slice(0, 3)), [['tidy-desk', 'Tidy Desk', 'my own way']]);
  // The person's own skill of a name the store has is never the store's to describe.
  assert.equal((await call(api, 'POST', '/api/skills/remove', { name: 'tidy-desk' })).status, 200);
  mkdirSync(join(home, 'skills', 'tidy-desk'), { recursive: true });
  writeFileSync(join(home, 'skills', 'tidy-desk', 'SKILL.md'), md('tidy-desk', '我自己写的'));
  assert.deepEqual(rows(await call(api, 'GET', '/api/skills', undefined), 'installed').map(row => (row as unknown[]).slice(0, 3)), [['tidy-desk', null, '我自己写的']]);
});

test('a catalog whose `en` is not three texts is refused whole', () => {
  const sealed = (en: unknown): Buffer => {
    const payload = Buffer.from(JSON.stringify({ schema: 'heya.skill-catalog.v1', serial: 1, issuedAt: '2026-11-11T00:00:00Z', withdrawn: [],
      skills: [{ name: 'tidy-desk', title: '整理桌面', description: '把桌面整理好', version: 1, sha256: 'a'.repeat(64), bytes: 10, uses: TEXT, minApi: 1, en }] }));
    return Buffer.from(JSON.stringify({ schema: 'heya.signed.v1', keyId: 't1', payload: payload.toString('base64'), signature: sign(null, Buffer.concat([SIGNED_PREFIX, payload]), pair.privateKey).toString('base64') }));
  };
  assert.deepEqual(verifyCatalog(sealed({ title: 'Tidy Desk', description: 'Tidies', notes: [] }), KEYS).skills[0]!.en, { title: 'Tidy Desk', description: 'Tidies', notes: [] });
  for (const bad of [{ title: 'Tidy Desk' }, 'Tidy Desk', { title: 'x'.repeat(81), description: '', notes: [] }, { title: 'a', description: 'b', notes: 'c' }]) assert.throws(() => verifyCatalog(sealed(bad), KEYS));
});
