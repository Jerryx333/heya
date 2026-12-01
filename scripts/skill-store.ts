// The owner's side of Heya's skill store.
// The shelf is in the repository: store/shelf.json says what is offered, store/skills/<name>/
// is each skill, store/packages/ the packages already made (a published package never
// changes, so its bytes are kept) and store/catalog.signed.json the last catalog signed.
//
//   node scripts/skill-store.ts check          every skill of the shelf can be offered as declared
//   node scripts/skill-store.ts build <out>    check, pack what is new, sign the catalog, write <out>
//
// build needs the store's private key (HEYA_SKILL_KEY, default
// ~/.config/heya/update-keys/skill-store.key); check does not. Publishing <out> is
// apps/desktop/scripts/publish-skills.sh, and the owner's call.
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleFromDir, decodePackage, encodePackage, inspect, treeDigest, validName, type Bundle, type Uses } from '../src/skills/bundle.ts';
import { SIGNED_PREFIX, SKILLS_API, STORE_KEYS, verifyCatalog, type Catalog, type CatalogEntry, type SkillWords, type Withdrawn } from '../src/skills/catalog.ts';

// title, description and notes are what the page shows in Chinese; en, the same three in
// English. description may be left out when the SKILL.md's own is Chinese (it is used then).
export type ShelfSkill = { name: string; title: string; description?: string; version: number; network: 'yes' | 'no'; secrets: 'yes' | 'no'; notes: string[]; en: SkillWords };
const HAN = /\p{Script=Han}/u;
export type Shelf = { skills: ShelfSkill[]; withdrawn: Withdrawn[] };
// Words that are the owner's own and must not reach a friend's Mac: seat and tool names of
// this setup, private hosts, home paths. A hit names the file; rewrite the line.
export const PRIVATE_WORDS = [/\baiw\b/i, /座位/, /主人/, /workbuddy/i, /codex-sol/i, /example-user/i, /example-mac-a/i, /\/Users\//, /~\/\.heya\b/, /\bheya (?:decision|memory|task|schedule)\b/, /@gmail\.com/i, /relay\./i];

type Packed = { skill: ShelfSkill; description: string; bundle: Bundle; uses: Uses; file: string; bytes: Buffer | null };

export function checkShelf(store: string): { problems: string[]; packed: Packed[]; shelf: Shelf } {
  const problems: string[] = [], packed: Packed[] = [];
  const shelf = JSON.parse(readFileSync(join(store, 'shelf.json'), 'utf8')) as Shelf;
  const seen = new Set<string>();
  for (const skill of shelf.skills) {
    const where = `store/skills/${skill.name}`;
    if (!validName(skill.name) || seen.has(skill.name.toLowerCase())) { problems.push(`${where}：名字不合法或重复`); continue; }
    seen.add(skill.name.toLowerCase());
    if (!Number.isSafeInteger(skill.version) || skill.version < 1 || !skill.title || !Array.isArray(skill.notes)) { problems.push(`${where}：shelf.json 里要有 title、正整数 version 和 notes`); continue; }
    let bundle: Bundle;
    try { bundle = bundleFromDir(join(store, 'skills', skill.name)); } catch (error) { problems.push(`${where}：${error instanceof Error ? error.message : String(error)}`); continue; }
    if (bundle.name !== skill.name) problems.push(`${where}：SKILL.md 的 name 是 ${bundle.name}`);
    if (bundle.description.trim() === '') problems.push(`${where}：SKILL.md 没有 description（页面上的那一句人话）`);
    // Both languages, each in its own: a Chinese page with an English sentence (or the other
    // way round) is what this is for. Latin names inside a Chinese sentence are fine.
    const description = skill.description ?? bundle.description, en = skill.en;
    // The title may be a product's name in Latin letters; the sentence and every note are Chinese.
    if (!HAN.test(description) || skill.notes.some(line => typeof line !== 'string' || !HAN.test(line)) || description.length > 2000) problems.push(`${where}：中文的 description（shelf.json 里写，或 SKILL.md 的）和每条 notes 要是中文，说明不超过 2000 字`);
    if (!en || typeof en.title !== 'string' || en.title === '' || en.title.length > 80 || typeof en.description !== 'string' || en.description === '' || en.description.length > 2000
      || !Array.isArray(en.notes) || en.notes.length !== skill.notes.length || en.notes.some(line => typeof line !== 'string' || line.length > 300)) { problems.push(`${where}：shelf.json 里要有 en：title、description 和与 notes 条数相同的 notes`); continue; }
    if (HAN.test(en.title + en.description + en.notes.join(''))) problems.push(`${where}：en 里有汉字`);
    for (const word of PRIVATE_WORDS) { const hit = word.exec([skill.title, description, ...skill.notes, en.title, en.description, ...en.notes].join('\n')); if (hit) problems.push(`${where}：shelf.json 里有私人或内部叫法「${hit[0]}」`); }
    const found = inspect(bundle);
    // The declaration may say more than the files show, never less.
    if (found.network === 'yes' && skill.network !== 'yes') problems.push(`${where}：声明不联网，但 ${found.hints.join('；')}`);
    if (found.secrets === 'yes' && skill.secrets !== 'yes') problems.push(`${where}：声明不要密钥，但 ${found.hints.join('；')}`);
    for (const file of bundle.files) {
      const text = file.data.toString('utf8');
      for (const word of PRIVATE_WORDS) { const hit = word.exec(text); if (hit) problems.push(`${where}/${file.path}：有私人或内部叫法「${hit[0]}」`); }
    }
    const file = join(store, 'packages', `${skill.name}-${skill.version}.skill`);
    let bytes: Buffer | null = null;
    if (existsSync(file)) {
      bytes = readFileSync(file);
      if (treeDigest(decodePackage(bytes)) !== treeDigest(bundle)) problems.push(`${where}：内容和已打包的 v${skill.version} 不一样，改了内容就把 shelf.json 里的 version 加一`);
    }
    packed.push({ skill, description, bundle, uses: { scripts: found.scripts, network: skill.network, secrets: skill.secrets, declared: true, notes: skill.notes, hints: [] }, file, bytes });
  }
  for (const gone of shelf.withdrawn ?? []) {
    if (!validName(gone.name) || seen.has(gone.name.toLowerCase()) || typeof gone.reason !== 'string' || typeof gone.block !== 'boolean') problems.push(`withdrawn ${gone.name}：要有 reason、block，且不能同时还在架上`);
    seen.add(String(gone.name).toLowerCase());
  }
  return { problems, packed, shelf };
}

export function buildShelf(store: string, out: string, keyPem: string, keyId: string, now: number, keys: ReadonlyMap<string, string> = STORE_KEYS): Catalog {
  const { problems, packed, shelf } = checkShelf(store);
  if (problems.length > 0) throw new Error(problems.join('\n'));
  mkdirSync(join(store, 'packages'), { recursive: true });
  mkdirSync(join(out, 'packages'), { recursive: true });
  const skills = packed.map((item): CatalogEntry => {
    const bytes = item.bytes ?? encodePackage(item.bundle);
    if (!item.bytes) writeFileSync(item.file, bytes);
    writeFileSync(join(out, 'packages', `${item.skill.name}-${item.skill.version}.skill`), bytes);
    return { name: item.skill.name, title: item.skill.title, description: item.description, version: item.skill.version,
      sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, uses: item.uses, minApi: SKILLS_API,
      en: { title: item.skill.en.title, description: item.skill.en.description, notes: item.skill.en.notes } };
  });
  const last = join(store, 'catalog.signed.json');
  let serial = Math.floor(now / 1000);
  if (existsSync(last)) {
    const before = verifyCatalog(readFileSync(last), keys);
    for (const entry of skills) { const was = before.skills.find(item => item.name === entry.name); if (was && was.version > entry.version) throw new Error(`${entry.name}：版本 ${entry.version} 比上次签的 ${was.version} 旧`); }
    serial = Math.max(serial, before.serial + 1);
  }
  const catalog: Catalog = { schema: 'heya.skill-catalog.v1', serial, issuedAt: new Date(now).toISOString(), skills, withdrawn: shelf.withdrawn ?? [] };
  const payload = Buffer.from(JSON.stringify(catalog));
  const envelope = Buffer.from(JSON.stringify({ schema: 'heya.signed.v1', keyId, payload: payload.toString('base64'), signature: sign(null, Buffer.concat([SIGNED_PREFIX, payload]), createPrivateKey(keyPem)).toString('base64') }));
  // What goes out is what a friend's Heya will accept: verified here with the keys it carries.
  verifyCatalog(envelope, keys);
  writeFileSync(join(out, 'catalog.signed.json'), envelope);
  writeFileSync(last, envelope);
  return catalog;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const store = fileURLToPath(new URL('../store', import.meta.url)), [verb, out] = process.argv.slice(2);
  try {
    if (verb === 'check' && out === undefined) {
      const { problems, packed } = checkShelf(store);
      for (const problem of problems) console.error(problem);
      if (problems.length > 0) process.exit(1);
      for (const item of packed) console.log(`${item.skill.name} v${item.skill.version}：${item.bundle.files.length} 个文件，${item.uses.scripts.length === 0 ? '只有说明文件' : `带程序文件 ${item.uses.scripts.join('、')}`}${item.bytes ? '' : '（新，还没打包）'}`);
    } else if (verb === 'build' && out !== undefined) {
      const key = process.env.HEYA_SKILL_KEY ?? join(homedir(), '.config', 'heya', 'update-keys', 'skill-store.key');
      const catalog = buildShelf(store, resolve(out), readFileSync(key, 'utf8'), 'k1', Date.now());
      console.log(`目录序号 ${catalog.serial}：上架 ${catalog.skills.map(entry => `${entry.name} v${entry.version}`).join('、') || '无'}；下架 ${catalog.withdrawn.map(entry => entry.name).join('、') || '无'}`);
      console.log(`发布目录 ${resolve(out)}；老板点头后跑 apps/desktop/scripts/publish-skills.sh ${resolve(out)}`);
    } else { console.error('用法：node scripts/skill-store.ts check | build <输出目录>'); process.exit(2); }
  } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); }
}
