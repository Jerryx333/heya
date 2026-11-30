// Skills on Heya for friends: the friend's agent gets Heya's own skill (heya-use, in
// the engine) and whatever it made under <HEYA_HOME>/skills, and is told where they are.
// The owner's heya gets and hears nothing of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_SKILLS, SKILL_NAME, heyaSkills, setHeyaSkills } from '../src/agent/skills.ts';
import { personaText } from '../src/agent/persona.ts';
import { taskPrompt } from '../src/agent/tasks.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));

function skill(dir: string, name: string): string {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: x\n---\n`);
  return realpathSync(join(dir, name));
}

test('a friend\'s session gets the skills made under its home and Heya\'s own, which keep their names', t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-heya-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const own = join(root, 'skills'), builtin = join(root, 'engine skills'), elsewhere = join(root, 'elsewhere');
  // Nothing made yet, no engine skills: nothing, and no throw.
  assert.deepEqual([...heyaSkills(own, builtin)], []);
  const mail = skill(own, 'mail-digest');
  skill(own, 'heya-use');
  // A link to a skill installed elsewhere counts; a folder without SKILL.md, a file and odd names do not.
  const linked = skill(elsewhere, 'chrome-use');
  symlinkSync(linked, join(own, 'chrome-use'));
  mkdirSync(join(own, 'no-skill-md'));
  writeFileSync(join(own, 'notes.txt'), 'x');
  skill(own, '.hidden');
  skill(own, 'has space');
  symlinkSync(join(root, 'gone'), join(own, 'dangling'));
  // Without Heya's own in the engine, nothing made under home passes for it.
  assert.deepEqual([...heyaSkills(own, builtin)].sort(), [['chrome-use', linked], ['mail-digest', mail]]);
  const heya = skill(builtin, 'heya-use');
  skill(builtin, 'heya-repro');
  assert.deepEqual([...heyaSkills(own, builtin)].sort(), [['chrome-use', linked], ['heya-use', heya], ['mail-digest', mail]]);
});

test('at most a hundred of the friend\'s skills are given, Heya\'s own besides', t => {
  const root = mkdtempSync(join(tmpdir(), 'heya-heya-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const own = join(root, 'skills'), builtin = join(root, 'engine');
  for (let i = 0; i < 103; i++) skill(own, `s${String(i).padStart(3, '0')}`);
  // Heya's name under home takes none of the hundred.
  skill(own, 'heya-use');
  const heya = skill(builtin, 'heya-use');
  const found = heyaSkills(own, builtin);
  assert.equal(found.size, 101);
  assert.equal(found.get('heya-use'), heya);
  assert.ok(found.has('s099') && !found.has('s100') && found.has('heya-use'));
});

test('the agent hears where the skills are on the friends\' build only', t => {
  t.after(() => setHeyaSkills(null));
  const off = personaText('/heya', undefined, undefined, undefined, undefined, false) + taskPrompt(3, '做点事') + taskPrompt(3, '做点事', undefined, undefined, true, true);
  assert.doesNotMatch(off, /heya-use/);
  setHeyaSkills('/h/agent/plugin/skills');
  assert.match(personaText('/heya', undefined, undefined, undefined, undefined, false), /## Heya 的技能\n- 用户要加技能、加工具[\s\S]*`\/h\/agent\/plugin\/skills\/heya-use\/SKILL\.md`/);
  for (const prompt of [taskPrompt(3, '做点事'), taskPrompt(3, '做点事', undefined, undefined, true, true)])
    assert.match(prompt, /这台 Mac 上的是 Heya 朋友版：用户要加技能、加工具.*`\/h\/agent\/plugin\/skills\/heya-use\/SKILL\.md`/);
});

test('Heya\'s own skills are skills, say where a new one goes, and carry nothing of the owner', () => {
  const privateMarkers = (process.env.HEYA_PRIVATE_MARKERS ?? '').split(',')
    .map(value => value.trim().toLowerCase()).filter(Boolean);
  const assertPublic = (text: string) => {
    const folded = text.toLowerCase();
    assert.ok(!privateMarkers.some(marker => folded.includes(marker)), 'skill contains a configured private marker');
  };
  for (const name of BUILTIN_SKILLS) {
    assert.match(name, SKILL_NAME);
    const text = readFileSync(join(REPO, 'skills', name, 'SKILL.md'), 'utf8');
    const head = /^---\nname: (.+)\ndescription: "(.+)"\n---\n/.exec(text);
    assert.ok(head, `${name}: front matter`);
    assert.equal(head[1], name);
    assert.ok(head[2]!.length <= 1024, 'description fits Claude Code\'s limit');
    // The owner's names, machines, paths and services stay out of what a friend's Mac gets.
    assertPublic(text);
    assert.doesNotMatch(text, /\/Users\/|主人|aiw|codex-sol|heya[-]private|\.claude\/skills/i);
  }
  // The settings table  goes with it, made from src/settings/items.ts without the owner's own rows.
  const settings = readFileSync(join(REPO, 'skills', 'heya-use', 'settings.md'), 'utf8');
  assertPublic(settings);
  assert.doesNotMatch(settings, /\/Users\/|主人|aiw|codex-sol|heya[-]private|小浣熊/i);
  const text = readFileSync(join(REPO, 'skills', 'heya-use', 'SKILL.md'), 'utf8');
  assert.match(text, /`HEYA_HOME` 指的文件夹下的 `skills\/<技能名>\/SKILL\.md`/);
  assert.match(text, /下一个新开的任务/);
  assert.match(text, /`settings\.md` 表/); assert.match(text, /--key-dialog/);
  // The engine carries it: scripts/engine.ts archives these paths of the commit.
  assert.match(readFileSync(join(REPO, 'scripts', 'engine.ts'), 'utf8'), /const HEYA_FILES = \[[^\]]*'skills\/heya-use'/);
});

test('the English course skill builds through the service `heya plugins` names, never a guessed port', () => {
  const text = readFileSync(join(REPO, 'skills', 'english-course', 'SKILL.md'), 'utf8');
  // The address comes from the read-only list (config and the engine's plugin manifests).
  assert.match(text, /heya plugins --json/);
  assert.match(text, /"name": "english"/);
  assert.match(text, /不要假设某个固定端口/);
  assert.doesNotMatch(text, /127\.0\.0\.1|:\d{4,5}\b/);
  // The three calls and what a failure means, in the words the App uses.
  assert.match(text, /\/api\/packs\/build/);
  assert.match(text, /\/api\/packs\/build\/<id>\/retry/);
  for (const code of ['ai-unavailable', 'ai-bad-output', 'too-long', 'invalid']) assert.match(text, new RegExp(code));
  assert.match(text, /English →「自由练」→「课程」选「自己做的」→「课」/);
  assert.match(text, /不能上传文件/);
  // The engine carries it beside heya-use.
  assert.match(readFileSync(join(REPO, 'scripts', 'engine.ts'), 'utf8'), /const HEYA_FILES = \[[^\]]*'skills\/english-course'/);
});
