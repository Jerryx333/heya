// The skills page as the one door to every skill Heya uses: Heya's own, the person's,
// the store's, and the ones another program (Claude Code, Codex, ~/.agents) keeps — borrowed
// by a link, never moved or copied. Everything here runs on temporary folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { SkillError, type SkillErrorCode } from '../src/skills/bundle.ts';
import type { Fetch } from '../src/skills/catalog.ts';
import { borrow, defaultElsewhere, setEnabled, unborrow, view, type ElsewhereRoot, type Home } from '../src/skills/home.ts';
import { skillsCli } from '../src/skills/cli.ts';
import { SKILL_ROUTE_NAMES, skillsRequest, skillsRoute, type SkillsApi } from '../src/channels/app/skill-routes.ts';
import type { AppRequest, AppResponse } from '../src/channels/app/http.ts';

const temp = (t: { after: (fn: () => void) => void }): string => { const dir = mkdtempSync(join(tmpdir(), 'heya-skill-borrow-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const md = (name: string, description = 'does a thing'): Buffer => Buffer.from(`---\nname: ${name}\ndescription: ${description}\n---\n`);
const offline: Fetch = async () => { throw new SkillError('network', 'offline'); };
function skill(dir: string, name: string, description = 'does a thing'): string {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, 'SKILL.md'), md(name, description));
  return realpathSync(join(dir, name));
}
const roots = (root: string): ElsewhereRoot[] => [
  { program: 'claude', dir: join(root, 'claude') }, { program: 'codex', dir: join(root, 'codex') }, { program: 'agents', dir: join(root, 'agents') },
];
const homeOf = (home: string, elsewhere: ElsewhereRoot[], builtin?: string | null): Home =>
  ({ home, managed: true, now: () => Date.parse('2026-11-16T00:00:00Z'), fetch: offline, elsewhere, ...(builtin !== undefined ? { builtin } : {}) });
const code = (run: () => unknown): SkillErrorCode | null => { try { run(); return null; } catch (error) { return error instanceof SkillError ? error.code : null; } };

test('other programs\' skills: valid, whole, not already Heya\'s, first program wins, never out of _待删', t => {
  const home = temp(t), other = temp(t), dirs = roots(other);
  for (const root of dirs) mkdirSync(root.dir, { recursive: true });
  // Same name in Claude Code and Codex: Claude Code's is the one offered.
  skill(dirs[0]!.dir, 'alpha', 'from Claude Code');
  skill(dirs[1]!.dir, 'alpha', 'from Codex');
  // Already among Heya's skills, in any case: not offered again.
  skill(join(home, 'skills'), 'taken');
  skill(dirs[0]!.dir, 'Taken');
  // Not a skill of either kind: no SKILL.md, a file, an invalid name, Heya's own name.
  mkdirSync(join(dirs[0]!.dir, 'empty'));
  writeFileSync(join(dirs[0]!.dir, 'notes.txt'), 'x');
  skill(dirs[0]!.dir, 'has space');
  skill(dirs[0]!.dir, 'heya-use');
  // Moved aside for the person to delete.
  skill(join(dirs[0]!.dir, '_待删'), 'retired');
  // A link to a skill of a shared folder still counts, at its real path.
  const shared = skill(join(other, 'shared'), 'linked-skill', 'linked');
  symlinkSync(shared, join(dirs[1]!.dir, 'linked-skill'));

  const seen = view(homeOf(home, dirs)).elsewhere;
  assert.deepEqual(seen.map(item => [item.name, item.program, item.description]), [
    ['alpha', 'claude', 'from Claude Code'], ['linked-skill', 'codex', 'linked'],
  ]);
  assert.equal(seen[1]!.dir, shared);
  // No roots configured: nothing read, nothing offered.
  assert.deepEqual(view(homeOf(home, [])).elsewhere, []);
});

test('Heya\'s own names are never offered by another program, nor borrowed, in any case', t => {
  const home = temp(t), other = temp(t), dirs = roots(other);
  skill(dirs[0]!.dir, 'heya-use');
  skill(dirs[1]!.dir, 'English-Course');
  const h = homeOf(home, dirs);
  // They stand for Heya's own whether a session here gets them or not: never a folder to borrow.
  assert.deepEqual(view(h).elsewhere, []);
  assert.equal(code(() => borrow(h, 'heya-use')), 'builtin');
  assert.equal(code(() => borrow(h, 'English-Course')), 'builtin');
  assert.equal(existsSync(join(home, 'skills', 'heya-use')), false);
  assert.equal(existsSync(join(home, 'skills', 'English-Course')), false);
});

test('a .borrowed that is there and cannot be read is never written over', t => {
  // Bad JSON, a JSON value that is not an object, and a record whose programs are not strings.
  for (const text of ['{', '[]', 'null', '"claude"', '{"alpha":7}']) {
    const home = temp(t), other = temp(t), dirs = roots(other);
    skill(dirs[0]!.dir, 'alpha');
    const skills = join(home, 'skills'), file = join(skills, '.borrowed');
    mkdirSync(skills, { recursive: true });
    writeFileSync(file, text);
    const h = homeOf(home, dirs);
    assert.equal(code(() => borrow(h, 'alpha')), 'unsafe-path', text);
    assert.equal(readFileSync(file, 'utf8'), text, `borrow rewrote a .borrowed it cannot read: ${text}`);
    assert.equal(existsSync(join(skills, 'alpha')), false, 'borrow made a link');
    assert.equal(code(() => unborrow(h, 'alpha')), 'unsafe-path', text);
    assert.equal(readFileSync(file, 'utf8'), text, `unborrow rewrote a .borrowed it cannot read: ${text}`);
  }
  // A dead link is there, and is not "nothing borrowed".
  const home = temp(t), other = temp(t), dirs = roots(other);
  skill(dirs[0]!.dir, 'alpha');
  const skills = join(home, 'skills');
  mkdirSync(skills, { recursive: true });
  symlinkSync(join(other, 'gone'), join(skills, '.borrowed'));
  const h = homeOf(home, dirs);
  assert.equal(code(() => borrow(h, 'alpha')), 'unsafe-path');
  assert.equal(code(() => unborrow(h, 'alpha')), 'unsafe-path');
});

test('a record of a program this heya does not know is kept, entry and all', t => {
  const home = temp(t), other = temp(t), dirs = roots(other);
  skill(dirs[0]!.dir, 'alpha');
  const skills = join(home, 'skills'), file = join(skills, '.borrowed');
  mkdirSync(skills, { recursive: true });
  const record = { alpha: 'claude', future: 'another-program', 'has space': 'codex' };
  writeFileSync(file, JSON.stringify(record));
  const h = homeOf(home, dirs);
  borrow(h, 'alpha');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), record);
  unborrow(h, 'alpha');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { future: 'another-program', 'has space': 'codex' });
});

test('不给 Heya 用 deletes the link only while it still points into another program\'s skills folder', t => {
  const home = temp(t), other = temp(t), dirs = roots(other);
  skill(dirs[0]!.dir, 'alpha');
  const h = homeOf(home, dirs), skills = join(home, 'skills'), link = join(skills, 'alpha');
  borrow(h, 'alpha');
  // A link the person made to somewhere else is not Heya's to delete, nor is its record.
  const outside = skill(join(other, 'outside'), 'alpha');
  rmSync(link);
  symlinkSync(outside, link);
  assert.equal(code(() => unborrow(h, 'alpha')), 'conflict');
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.equal(existsSync(join(outside, 'SKILL.md')), true);
  assert.deepEqual(JSON.parse(readFileSync(join(skills, '.borrowed'), 'utf8')), { alpha: 'claude' });
  // A link into another of the three folders is still that link.
  rmSync(link);
  const codexSkill = skill(dirs[1]!.dir, 'alpha');
  symlinkSync(codexSkill, link);
  unborrow(h, 'alpha');
  assert.equal(existsSync(link), false);
  assert.equal(existsSync(join(codexSkill, 'SKILL.md')), true);
  // So is one whose skill the other program removed meanwhile: it still says where it points.
  borrow(h, 'alpha');
  rmSync(link);
  symlinkSync(join(dirs[0]!.dir, 'gone'), link);
  unborrow(h, 'alpha');
  assert.equal(existsSync(link), false);
});

test('a test run never reads the Mac\'s own folders for another program\'s skills', () => {
  // node --test marks the test file's process (and the daemons it starts) with NODE_TEST_CONTEXT.
  assert.deepEqual(defaultElsewhere(), []);
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    const roots = defaultElsewhere();
    assert.deepEqual(roots.map(root => root.program), ['claude', 'codex', 'agents']);
    assert.equal(roots.every(root => root.dir.startsWith(homedir())), true);
  } finally {
    if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved;
  }
});

test('给 Heya 用 links the other program\'s folder and records who it came from; 不给 Heya 用 leaves it alone', t => {
  const home = temp(t), other = temp(t), dirs = roots(other), real = skill(dirs[0]!.dir, 'alpha', 'from Claude Code');
  const h = homeOf(home, dirs);
  assert.deepEqual(view(h).installed, []);
  borrow(h, 'alpha');
  const link = join(home, 'skills', 'alpha');
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.equal(realpathSync(link), real);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'skills', '.borrowed'), 'utf8')), { alpha: 'claude' });
  const installed = view(h).installed;
  assert.deepEqual(installed.map(skill => [skill.name, skill.group, skill.origin.kind, skill.origin.kind === 'borrowed' ? skill.origin.program : null]), [['alpha', 'own', 'borrowed', 'claude']]);
  assert.deepEqual(view(h).elsewhere, [], 'a borrowed one is not offered again');
  // The same name twice is a conflict; an unknown one is not found.
  assert.equal(code(() => borrow(h, 'alpha')), 'conflict');
  assert.equal(code(() => borrow(h, 'nope')), 'unknown-skill');
  // 不给 Heya 用: the link and the record go; the folder it pointed to stays as it is.
  unborrow(h, 'alpha');
  assert.equal(existsSync(link), false);
  assert.equal(existsSync(join(real, 'SKILL.md')), true);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'skills', '.borrowed'), 'utf8')), {});
  assert.deepEqual(view(h).installed, []);
  assert.equal(code(() => unborrow(h, 'alpha')), 'unknown-skill');
  // A real folder that took the link's place is not Heya's to delete.
  borrow(h, 'alpha');
  rmSync(link);
  mkdirSync(link);
  writeFileSync(join(link, 'SKILL.md'), md('alpha'));
  assert.equal(code(() => unborrow(h, 'alpha')), 'conflict');
  assert.equal(existsSync(join(link, 'SKILL.md')), true);
});

test('a session takes a hundred skills, Heya\'s own besides: the hundred and first is not borrowed', t => {
  const home = temp(t), other = temp(t), dirs = roots(other);
  for (let i = 0; i < 100; i++) skill(join(home, 'skills'), `s${String(i).padStart(3, '0')}`);
  skill(dirs[0]!.dir, 'one-more');
  assert.equal(code(() => borrow(homeOf(home, dirs, join(other, 'engine')), 'one-more')), 'conflict');
});

test('Heya\'s own skills are listed only when a session here gets them, and are neither switched off nor removed', t => {
  const home = temp(t), engine = temp(t);
  skill(engine, 'heya-use', 'how to use Heya');
  skill(engine, 'english-course', 'build an English course');
  // A folder of that name under the person's skills never stands for Heya's own.
  skill(join(home, 'skills'), 'heya-use', 'mine');
  const withBuiltin = view(homeOf(home, [], engine)).installed;
  assert.deepEqual(withBuiltin.map(skill => [skill.name, skill.group, skill.origin.kind]), [['heya-use', 'builtin', 'builtin'], ['english-course', 'builtin', 'builtin']]);
  assert.equal(withBuiltin[0]!.description, 'how to use Heya');
  assert.deepEqual(view(homeOf(home, [], null)).installed, [], 'no session gets them, so they are not in use');
  const h = homeOf(home, [], engine);
  assert.equal(code(() => setEnabled(h, 'heya-use', false)), 'builtin');
  assert.equal(code(() => unborrow(h, 'heya-use')), 'unknown-skill');
});

test('heya skills borrow|unborrow and the same two routes the page uses', async t => {
  const home = temp(t), other = temp(t), dirs = roots(other), real = skill(dirs[2]!.dir, 'alpha', 'from the shared folder');
  const out: string[] = [], err: string[] = [];
  const run = (...args: string[]): Promise<number> => { out.length = 0; err.length = 0; return skillsCli(home, args, { out: line => out.push(line), err: line => err.push(line) }, { elsewhere: dirs }); };
  assert.equal(await run(), 0);
  assert.match(out.join('\n'), /没给 Heya 用的（1）[\s\S]*alpha（来自 通用目录）：from the shared folder[\s\S]*heya skills borrow alpha/);
  assert.equal(await run('borrow', 'alpha'), 0);
  assert.match(out.join('\n'), /alpha 已给 Heya 用，下一个新任务起生效/);
  assert.equal(realpathSync(join(home, 'skills', 'alpha')), real);
  assert.equal(await run('--json'), 0);
  const seen = JSON.parse(out[0]!) as { installed: { name: string; origin: { kind: string; program?: string } }[]; elsewhere: unknown[] };
  assert.deepEqual([seen.installed[0]!.name, seen.installed[0]!.origin.kind, seen.installed[0]!.origin.program, seen.elsewhere.length], ['alpha', 'borrowed', 'agents', 0]);
  assert.equal(await run('unborrow', 'alpha'), 0);
  assert.match(out.join('\n'), /原来的文件夹没动/);
  assert.equal(existsSync(join(real, 'SKILL.md')), true);

  // The routes are registered like the rest of the page's.
  for (const route of ['POST /api/skills/borrow', 'POST /api/skills/unborrow']) assert.equal(SKILL_ROUTE_NAMES.includes(route), true, route);
  assert.equal(skillsRoute('POST', '/api/skills/borrow'), true);
  const api: SkillsApi = { home: homeOf(home, dirs), whitelist: () => new Map() };
  const call = async (pathname: string, body: unknown): Promise<{ status: number; body: unknown }> => {
    const answer = { status: 0, body: null as unknown };
    const request = { method: 'POST', pathname, body: Buffer.from(JSON.stringify(body)) } as unknown as AppRequest;
    const response = { json: (status: number, value: unknown) => { answer.status = status; answer.body = value; }, error: (status: number, error: string) => { answer.status = status; answer.body = { error }; } } as unknown as AppResponse;
    await skillsRequest(api, request, response, true, () => {});
    return answer;
  };
  assert.deepEqual(await call('/api/skills/borrow', { name: 'alpha' }), { status: 200, body: { ok: true } });
  assert.deepEqual(await call('/api/skills/unborrow', { name: 'alpha' }), { status: 200, body: { ok: true } });
  assert.deepEqual(await call('/api/skills/unborrow', { name: 'alpha' }), { status: 404, body: { error: 'unknown-skill' } });
  for (const body of [{}, { name: 7 }, { name: 'alpha', extra: 1 }]) assert.deepEqual(await call('/api/skills/borrow', body), { status: 400, body: { error: 'invalid' } }, JSON.stringify(body));
});
