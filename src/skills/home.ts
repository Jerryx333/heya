// The skills of this Mac: <HEYA_HOME>/skills. The folder is the truth: a skill is
// there or it is not, and what the page knows of one (where it came from, what was
// installed) is a file inside it, gone with it. There is no table to drift from what an
// agent wrote or deleted by hand. Every write to that directory is in this file, under one
// lock; the daemon (the App's routes) and `heya skills` call the same functions.
//
//   <skills>/<name>/SKILL.md …            the skill
//   <skills>/<name>/.heya.json            Mark; none: the person's own
//   <skills>/<name>                       a link to another program's skill, given to Heya by hand (borrowed,.borrowed)
//   <skills>/.borrowed                    the links borrowed from another program: name → program
//   <skills>/.off                         the names switched off (a link to another tool's skill has no folder of ours to mark)
//   <skills>/.catalog.json                the verified catalog and the highest serial seen
//   <skills>/.staging/<id>/…              planned, not applied (an hour)
//   <skills>/.trash/<name>-<ms>.<why>/…   removed, replaced or being replaced (a week)
//   <skills>/.lock                        the writers' lock (an empty database: the lock is the system's)
// Names starting with "." are no SkillName: the sessions' loader skips them as it is.
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { SkillError, bundleFromDir, frontMatter, inspect, treeDigest, validName, type Bundle, type SkillName, type Uses } from './bundle.ts';
export { switchedOff } from '../agent/skills.ts';
import { SKILLS_API, fetchStoreBundle, readCatalog, refreshCatalog, type Catalog, type CatalogEntry, type Fetch } from './catalog.ts';
import { BUILTIN_SKILLS, adoptedNames, heyaSkills, switchedOff } from '../agent/skills.ts';
import { bundleFromGithub, parseGithubLink, type GithubSource } from './github.ts';

// The programs whose skills folder the page reads. Order is first-come-first-served
// when two of them have a skill of the same name.
export type Program = 'claude' | 'codex' | 'agents';
export type ElsewhereRoot = { program: Program; dir: string };
// One skill found in another program's folder and not in Heya's: giving it to Heya links it.
export type ElsewhereSkill = { name: SkillName; description: string; program: Program; dir: string };
// Where another program keeps its skills. `elsewhere` on a Home may replace it (tests, another Mac).
export const ELSEWHERE_ROOTS = (home = homedir()): ElsewhereRoot[] => [
  { program: 'claude', dir: join(home, '.claude', 'skills') },
  { program: 'codex', dir: join(home, '.codex', 'skills') },
  { program: 'agents', dir: join(home, '.agents', 'skills') },
];
// What the daemon looks in when nothing is set: the three above, except in a test run,
// which must never read the Mac it runs on. `node --test` marks its test files and the
// child processes they start with NODE_TEST_CONTEXT; a test that wants folders gives them
// through `elsewhere`.
export const defaultElsewhere = (): readonly ElsewhereRoot[] =>
  process.env.NODE_TEST_CONTEXT === undefined ? ELSEWHERE_ROOTS() : [];

export type Origin =
  | { kind: 'own' }                               // no mark: an agent wrote it, or the person put it there
  | { kind: 'folder' }                            // imported from a folder of this Mac (the path is not kept)
  | { kind: 'github'; source: GithubSource }
  | { kind: 'store'; version: number; sha256: string }
  | { kind: 'builtin' }                           // Heya's own, shipped in the engine; not removable
  | { kind: 'borrowed'; program: Program };       // a link to another program's skill
// tree: treeDigest when installed. uses: the store's signed declaration (store only).
// blocked: the catalog's reason, while it withdraws the skill with block.
export type Mark = { v: 1; origin: Origin; installedAt: string; tree: string; uses?: Uses; blocked?: string };

export type Installed = {
  name: SkillName; description: string;
  dir: string;                                    // where it is on this Mac (links followed): what an agent asked to explain or change it reads
  linked: boolean;                                // a link to a folder kept elsewhere (another tool's, a repository): removing it removes the link alone
  title: string | null;                           // store only: the shelf's name for it, from the cached catalog
  group: 'own' | 'store' | 'builtin';             // own: everything not from the store; builtin: Heya's own
  origin: Origin; enabled: boolean;
  uses: Uses;                                     // store, unchanged: the declaration it was installed with; else inspect()
  changed: boolean;                               // the folder is not what was installed (shown; an update asks before replacing)
  problem: 'invalid' | 'too-many' | null;         // cannot be read whole (a link inside, too large); beyond the 100 a session takes
  update: { version: number } | null;             // store only, from the cached catalog
  withdrawn: { reason: string; blocked: boolean } | null;
};
export type SkillsView = {
  managed: boolean;                               // false on the owner's heya: read-only, see ownerView
  installed: Installed[];
  available: CatalogEntry[];                      // in the catalog, not installed from the store, not withdrawn
  elsewhere: ElsewhereSkill[];                    // in another program's folder, not given to Heya
  catalog: { fetchedAt: string | null; error: string | null };
};

export type Source = { store: SkillName } | { path: string } | { github: string };
// What the person must have agreed to before apply: it carries program files; it does not
// come from the store (a folder, a link: nobody vouched for it, and a skill is instructions
// every later task reads, so one a web page talked an agent into adding must not go in
// unseen); it replaces a skill of their own; it replaces a store skill changed by hand.
export type Confirm = 'scripts' | 'unsigned' | 'replace-own' | 'replace-changed';
export const CONFIRMS: readonly Confirm[] = ['scripts', 'unsigned', 'replace-own', 'replace-changed'];
// tree: treeDigest of what is there. apply refuses when it is no longer that; what cannot be read whole is not replaced at all.
export type Replaces = { group: 'own' | 'store'; version: number | null; changed: boolean; tree: string };
export type Plan = {
  id: string; name: SkillName; description: string; origin: Origin;
  files: { path: string; bytes: number }[]; bytes: number; uses: Uses;
  replaces: Replaces | null;
  confirm: Confirm[];
};

// roots and keys: the store's, when not Heya's own (a trial's directory, tests).
// builtin: the engine's skills folder, set only when a session on this Mac would get Heya's own
// skills (src/agent/session.ts's heyaSkills, src/agent/native/runtime.ts); null or unset: not listed.
// elsewhere: the folders of other programs to look in; none or unset: nothing.
export type Home = { home: string; managed: boolean; now: () => number; fetch: Fetch; roots?: string[]; keys?: ReadonlyMap<string, string>;
  builtin?: string | null; elsewhere?: readonly ElsewhereRoot[] };
export const MOST_SKILLS = 100, STAGING_MS = 3_600_000, TRASH_MS = 7 * 86_400_000, LOCK_WAIT_MS = 3_000;
const UNKNOWN: Uses = { scripts: [], network: 'unknown', secrets: 'unknown', declared: false, notes: [], hints: [] };
const PLAN_ID = /^p[0-9a-f]{16}$/;

export const skillsDir = (home: string): string => join(resolve(home), 'skills');
const catalogFile = (h: Home): string | null => (h.managed ? join(skillsDir(h.home), '.catalog.json') : null);
// The catalog kept on this Mac, verified again; null when there is none.
export const cachedCatalog = (h: Home): Catalog | null => readCatalog(catalogFile(h), h.keys).catalog;
const fold = (name: string): string => name.toLowerCase();
const unmanaged = (h: Home): void => { if (!h.managed) throw new SkillError('unmanaged', 'the skills of this Mac are managed by its configuration, not here'); };

function writeAtomic(file: string, text: string): void {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  renameSync(temporary, file);
}
//.staging and.trash are ours alone, and real directories: through a link there, a plan
// would be written and a sweep would delete outside the skills.
function ours(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new SkillError('unsafe-path', 'a folder Heya keeps among the skills is a link; remove it first');
  return dir;
}
const plain = (dir: string): boolean => { try { return lstatSync(dir).isDirectory(); } catch { return false; } };
function readJson(file: string): unknown { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } }

function readMark(dir: string): Mark | null {
  const value = readJson(join(dir, '.heya.json')) as Mark | null;
  if (value === null || typeof value !== 'object' || value.v !== 1 || typeof value.tree !== 'string' || value.origin === null || typeof value.origin !== 'object') return null;
  const kind = (value.origin as { kind?: unknown }).kind;
  return kind === 'folder' || kind === 'github' || kind === 'store' ? value : null;
}

function writeOff(skills: string, off: Set<string>): void { writeAtomic(join(skills, '.off'), JSON.stringify([...off].sort())); }

// One writer at a time, across the daemon and `heya skills`: a write transaction on a
// database that holds nothing. The operating system's lock on that file is the lock, so a
// holder that dies lets go of it and nobody ever takes it from one that lives.
function locked<T>(skills: string, run: () => T): T {
  mkdirSync(skills, { recursive: true, mode: 0o700 });
  const file = join(skills, '.lock');
  let was: ReturnType<typeof lstatSync> | null = null;
  try { was = lstatSync(file); } catch { /* not made yet */ }
  if (was && !was.isFile()) throw new SkillError('unsafe-path', 'a file Heya keeps among the skills is a link or a folder; remove it first');
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file);
    try { db.exec(`PRAGMA busy_timeout = ${LOCK_WAIT_MS}; BEGIN IMMEDIATE`); } catch (error) { db.close(); throw error; }
  } catch (error) {
    if ((error as { errcode?: number }).errcode === 5 || /locked|busy/i.test(String((error as Error).message))) throw new SkillError('busy', 'another change to the skills is under way; try again in a moment');
    // Never deleted and made again here: between two writers that would be the old gap. What is no database is the person's to remove.
    if (/not a database/i.test(String((error as Error).message))) throw new SkillError('unsafe-path', 'the file .lock among the skills is not Heya\'s; remove it first');
    throw error;
  }
  try { return run(); } finally { try { db.exec('ROLLBACK'); } catch { /* nothing open */ } db.close(); }
}

type Found = { name: SkillName; dir: string; real: string; link: boolean; mark: Mark | null };
// What the sessions' loader finds, by the same rule: a valid name, SKILL.md a file (links followed).
function found(skills: string): Found[] {
  let names: string[] = [];
  try { names = readdirSync(skills).filter(validName).sort(); } catch { return []; }
  const list: Found[] = [];
  for (const name of names) {
    const dir = join(skills, name);
    try {
      const real = realpathSync(dir);
      if (!statSync(join(real, 'SKILL.md')).isFile()) continue;
      const link = lstatSync(dir).isSymbolicLink();
      list.push({ name, dir, real, link, mark: link ? null : readMark(dir) });
    } catch { /* no skill */ }
  }
  return list;
}

function describe(skill: Found): { bundle: Bundle | null; description: string } {
  try { const bundle = bundleFromDir(skill.real, skill.name); return { bundle, description: bundle.description }; }
  catch {
    try { return { bundle: null, description: frontMatter(readFileSync(join(skill.real, 'SKILL.md'), 'utf8').slice(0, 65_536)).description }; }
    catch { return { bundle: null, description: '' }; }
  }
}

// A link's folder is somebody else's (a whole repository, often): its SKILL.md's first lines
// are read, the rest is not walked, and nothing is said about what it uses. A link recorded
// in.borrowed says which program it came from.
function linkedOf(skill: Found, off: Set<string>, borrowed: Map<string, Program>): Installed {
  let description = '';
  try { description = frontMatter(readFileSync(join(skill.real, 'SKILL.md'), 'utf8').slice(0, 65_536)).description; } catch { /* not there now */ }
  const program = borrowed.get(skill.name);
  return { name: skill.name, description, dir: skill.real, linked: true, title: null, group: 'own', origin: program ? { kind: 'borrowed', program } : { kind: 'own' }, enabled: !off.has(fold(skill.name)), uses: UNKNOWN, changed: false, problem: null, update: null, withdrawn: null };
}

function installedOf(skill: Found, off: Set<string>, catalog: Catalog | null, borrowed: Map<string, Program>): Installed {
  if (skill.link) return linkedOf(skill, off, borrowed);
  const { bundle, description } = describe(skill), mark = skill.mark;
  const origin: Origin = mark?.origin ?? { kind: 'own' }, store = origin.kind === 'store';
  const changed = mark !== null && (bundle === null || treeDigest(bundle) !== mark.tree);
  const entry = store ? catalog?.skills.find(item => item.name === skill.name) : undefined;
  const gone = store ? catalog?.withdrawn.find(item => item.name === skill.name) : undefined;
  return {
    name: skill.name, description, dir: skill.real, linked: false, group: store ? 'store' : 'own', origin, enabled: !off.has(fold(skill.name)),
    uses: store && !changed && mark?.uses ? mark.uses : bundle ? inspect(bundle) : UNKNOWN,
    changed, problem: bundle === null ? 'invalid' : null,
    title: entry && origin.kind === 'store' ? entry.title : null,
    update: entry && origin.kind === 'store' && entry.version > origin.version && entry.minApi <= SKILLS_API ? { version: entry.version } : null,
    withdrawn: gone ? { reason: gone.reason, blocked: mark?.blocked !== undefined } : null,
  };
}

//.borrowed: name → the program whose folder the link points into. A name that is no skill
// name, or a program this heya does not know, is left out of `record` rather than guessed at;
// `raw` keeps every entry, so a write puts the ones we do not understand back as they were.
// readable is false for a record that is there and cannot be read (bad JSON, not an object,
// a dead link): writing over that would silently drop the person's links.
type Borrowed = { record: Map<string, Program>; raw: Record<string, unknown>; readable: boolean };
function readBorrowed(skills: string): Borrowed {
  const file = join(skills, '.borrowed'), nothing = (readable: boolean): Borrowed => ({ record: new Map(), raw: Object.create(null) as Record<string, unknown>, readable });
  try { lstatSync(file); } catch (error) {
    return nothing((error as NodeJS.ErrnoException).code === 'ENOENT'); // a dead link is there: reading it below fails
  }
  let value: unknown;
  try { value = JSON.parse(readFileSync(file, 'utf8')); } catch { return nothing(false); }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return nothing(false);
  const raw = value as Record<string, unknown>, record = new Map<string, Program>();
  for (const [name, program] of Object.entries(raw)) {
    if (typeof program !== 'string') return nothing(false);
    if (validName(name) && (program === 'claude' || program === 'codex' || program === 'agents')) record.set(name, program);
  }
  return { record, raw, readable: true };
}
function writeBorrowed(skills: string, record: Record<string, unknown>): void {
  // A null prototype: a key such as `__proto__` in a mended file stays a key, not the prototype.
  const sorted: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const name of Object.keys(record).sort()) sorted[name] = record[name];
  writeAtomic(join(skills, '.borrowed'), JSON.stringify(sorted));
}
const borrowedUnreadable = (): SkillError => new SkillError('unsafe-path', 'the record of skills borrowed from other programs (.borrowed) cannot be read; mend or delete it');

// A skill folder moved aside for the person to delete is not one to offer: neither the
// folder itself nor anything inside one.
const RETIRING = '_待删';
const retiring = (path: string): boolean => path.split(sep).includes(RETIRING);

// The skills of other programs on this Mac: a valid name, a SKILL.md, not inside a
// _待删 folder, and not a name Heya's own skills folder already has (any case). The roots
// are looked at in order; the first program with that name wins.
function elsewhereOf(h: Home): ElsewhereSkill[] {
  // Heya's own names are never another program's to give, in any case: a session takes them
  // from the engine, and a folder of that name here stands for nothing.
  const taken = new Set<string>(BUILTIN_SKILLS.map(fold));
  try { for (const entry of readdirSync(skillsDir(h.home))) taken.add(fold(entry)); } catch { /* not made yet */ }
  const seen = new Set<string>(), list: ElsewhereSkill[] = [];
  for (const root of h.elsewhere ?? []) {
    let names: string[] = [];
    try { names = readdirSync(root.dir).filter(validName).sort(); } catch { continue; }
    for (const name of names) {
      if (taken.has(fold(name)) || seen.has(fold(name))) continue;
      const dir = join(root.dir, name);
      let real: string;
      try {
        real = realpathSync(dir);
        if (!statSync(join(real, 'SKILL.md')).isFile()) continue;
      } catch { continue; }
      if (retiring(dir) || retiring(real)) continue;
      let description = '';
      try { description = frontMatter(readFileSync(join(real, 'SKILL.md'), 'utf8').slice(0, 65_536)).description; } catch { /* not there now */ }
      seen.add(fold(name));
      list.push({ name, description, program: root.program, dir: real });
    }
  }
  return list;
}

// Heya's own skills, when a session here gets them: only from the engine's folder,
// never from <HEYA_HOME>/skills, and never removable or switchable.
function builtinOf(h: Home): Installed[] {
  if (!h.builtin) return [];
  const list: Installed[] = [];
  for (const name of BUILTIN_SKILLS) {
    const dir = join(h.builtin, name);
    let real: string;
    try {
      real = realpathSync(dir);
      if (!statSync(join(real, 'SKILL.md')).isFile()) continue;
    } catch { continue; }
    const entry = installedOf({ name, dir, real, link: false, mark: null }, new Set(), null, new Map());
    list.push({ ...entry, group: 'builtin', origin: { kind: 'builtin' } });
  }
  return list;
}

// The directory as it is now beside the cached catalog. No network, no write.
export function view(h: Home): SkillsView {
  unmanaged(h);
  const skills = skillsDir(h.home), off = switchedOff(skills), state = readCatalog(catalogFile(h), h.keys);
  // Heya's own names are never taken from <HEYA_HOME>/skills (src/agent/skills.ts): the
  // engine's own stand for them, or nothing does.
  const builtin = builtinOf(h), borrowed = readBorrowed(skills).record;
  const installed = [...found(skills).filter(skill => !BUILTIN_SKILLS.some(name => fold(name) === fold(skill.name)))
    .map(skill => installedOf(skill, off, state.catalog, borrowed)), ...builtin];
  // Heya's own are added besides the hundred a session takes, not among them.
  let taken = 0;
  for (const skill of installed) if (skill.group !== 'builtin' && skill.enabled && ++taken > MOST_SKILLS) skill.problem = 'too-many';
  const fromStore = new Set(installed.filter(skill => skill.group === 'store').map(skill => skill.name));
  return {
    managed: true, installed, elsewhere: elsewhereOf(h),
    available: (state.catalog?.skills ?? []).filter(entry => !fromStore.has(entry.name) && entry.minApi <= SKILLS_API),
    catalog: { fetchedAt: state.fetchedAt, error: state.error ?? refreshFailed.get(resolve(h.home)) ?? null },
  };
}

// The owner's heya: the whitelisted skills (agent.skills, name → directory) read-only and
// the store's shelf to look at. Nothing under <HEYA_HOME>/skills is read or made there.
export function ownerView(h: Home, whitelist: Map<string, string>): SkillsView {
  const state = readCatalog(null, h.keys);
  const installed = [...whitelist].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, dir]): Installed => {
    let description = '';
    try { description = frontMatter(readFileSync(join(dir, 'SKILL.md'), 'utf8').slice(0, 65_536)).description; } catch { /* not there now */ }
    return { name, description, dir, linked: true, title: null, group: 'own', origin: { kind: 'own' }, enabled: true, uses: UNKNOWN, changed: false, problem: null, update: null, withdrawn: null };
  });
  return { managed: false, installed, available: state.catalog?.skills ?? [], elsewhere: [], catalog: { fetchedAt: state.fetchedAt, error: state.error ?? refreshFailed.get(resolve(h.home)) ?? null } };
}

// The whitelisted skills (agent.skills, resolved under source as the sessions' plugin does)
// handed over to the page, once each: a link under the skills,
// and the name in.adopted, which is what makes the sessions take it from here
// (src/agent/session.ts) and what keeps one removed on the page from coming back. A name
// already taken among the skills is left as it is, and recorded all the same: what is
// there is what the person put there. One that cannot be found is tried again next time.
export function adopt(h: Home, names: readonly string[], source: string): string[] {
  unmanaged(h);
  const skills = skillsDir(h.home), record = join(skills, '.adopted');
  // A record that is there and cannot be read is not "none handed over": taking it for
  // that would bring back every skill removed on the page. Nothing is handed over until
  // the person mends or deletes it (the sessions take the whitelist meanwhile).
  const readable = (): boolean => {
    try { lstatSync(record); } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; } // a dead link is there too
    const value = readJson(record); return Array.isArray(value) && value.every(name => typeof name === 'string'); };
  if (!readable()) throw new SkillError('unsafe-path', 'the record of skills handed over (.adopted) cannot be read; mend or delete it');
  const todo = names.filter(name => validName(name) && !adoptedNames(skills).has(name));
  if (todo.length === 0) return [];
  return locked(skills, () => {
    if (!readable()) throw new SkillError('unsafe-path', 'the record of skills handed over (.adopted) cannot be read; mend or delete it');
    const adopted = adoptedNames(skills), made: string[] = [], off = switchedOff(skills);
    // Handed over means "the sessions take it from here": only said of a name they do find
    // here. A skill of that very name is the person's own and stands for it; anything else
    // in the way (an empty folder, a file, a dead link, a name differing in case) leaves
    // the skill on the whitelist. So does the 101st: a session takes MOST_SKILLS from here.
    const here = found(skills), loaded = heyaSkills(skills, null);
    let entries: string[] = [], room = MOST_SKILLS - here.filter(skill => !off.has(fold(skill.name))).length;
    try { entries = readdirSync(skills).map(fold); } catch { /* none */ }
    for (const name of todo) {
      if (adopted.has(name)) continue;
      // One of that name here stands for it when the sessions do take it (among the first
      // MOST_SKILLS), or the person switched it off.
      if (here.some(skill => skill.name === name)) { if (off.has(fold(name)) || loaded.has(name)) adopted.add(name); continue; }
      if (entries.includes(fold(name)) || room <= 0) continue;
      let real: string;
      try { real = realpathSync(join(source, name)); if (!statSync(join(real, 'SKILL.md')).isFile()) continue; } catch { continue; }
      symlinkSync(real, join(skills, name));
      entries.push(fold(name)); made.push(name); adopted.add(name); room--;
    }
    writeAtomic(record, JSON.stringify([...adopted].sort()));
    return made;
  });
}

// Fetches and verifies the catalog again; what it withdraws with block is switched off at once.
// Returns why no newer catalog was taken (null: it was). The page shows that beside the cached
// catalog until a refresh succeeds: kept in memory, per home.
const refreshFailed = new Map<string, string>();
export async function refresh(h: Home): Promise<string | null> {
  const { error } = await refreshCatalog(catalogFile(h), h.fetch, { roots: h.roots, keys: h.keys, now: h.now });
  if (error) refreshFailed.set(resolve(h.home), error); else refreshFailed.delete(resolve(h.home));
  if (h.managed) sweep(h);
  return error;
}

function replacesOf(skills: string, name: SkillName, catalog: Catalog | null): Replaces | null {
  const same = found(skills).find(skill => fold(skill.name) === fold(name));
  if (!same) {
    // A folder of that name that is no skill (no SKILL.md) is not ours to overwrite either.
    if (readdirSync(skills).some(entry => fold(entry) === fold(name))) throw new SkillError('conflict', `there is already a folder named ${name} among the skills`);
    return null;
  }
  if (same.name !== name) throw new SkillError('conflict', `there is already a skill named ${same.name}`);
  const now = installedOf(same, new Set(), catalog, new Map()), { bundle } = describe(same);
  // What cannot be read whole cannot be told from what it is a moment later: not replaced unseen.
  if (!bundle) throw new SkillError('conflict', `the ${name} that is there cannot be read whole (a link inside, or too large): remove it first`);
  if (now.group === 'builtin') throw new SkillError('builtin', `Heya's own skill ${name} cannot be replaced`);
  return { group: now.group, version: now.origin.kind === 'store' ? now.origin.version : null, changed: now.changed, tree: treeDigest(bundle) };
}

export function usesLocalSkillFolder(from: unknown, update?: unknown): from is { path: unknown } {
  return typeof update !== 'string' && from !== null && typeof from === 'object' &&
    !('store' in from) && 'path' in from;
}

// The source as a Bundle, staged with its mark under.staging/<id>: nothing installed is
// touched yet. { path } only from this Mac (the caller says so with local: a device
// reaching the daemon through the relay gets 'local-only').
export async function plan(h: Home, from: Source, options: { local?: boolean } = {}): Promise<Plan> {
  unmanaged(h);
  const skills = skillsDir(h.home);
  sweep(h);
  let bundle: Bundle, origin: Origin, uses: Uses;
  if ('store' in from) {
    let state = readCatalog(catalogFile(h), h.keys);
    if (!state.catalog) state = await refreshCatalog(catalogFile(h), h.fetch, { roots: h.roots, keys: h.keys, now: h.now });
    if (!state.catalog) throw new SkillError(state.error === 'network' || state.error === null ? 'network' : state.error, 'the store\'s catalog could not be had');
    const entry = state.catalog.skills.find(item => item.name === from.store);
    if (!entry) throw new SkillError('unknown-skill', `the store has no skill named ${String(from.store).slice(0, 64)}`);
    bundle = await fetchStoreBundle(entry, h.fetch, h.roots);
    origin = { kind: 'store', version: entry.version, sha256: entry.sha256 }; uses = entry.uses;
  } else if (usesLocalSkillFolder(from)) {
    if (!options.local) throw new SkillError('local-only', 'a folder can only be imported on the Mac itself');
    if (typeof from.path !== 'string' || !isAbsolute(from.path)) throw new SkillError('invalid', 'the folder\'s full path is needed');
    let real: string;
    try { real = realpathSync(from.path); } catch { throw new SkillError('invalid', 'the folder cannot be read'); }
    let home = skills;
    try { home = realpathSync(skills); } catch { /* not made yet */ }
    if (real === home || real.startsWith(home + sep)) throw new SkillError('invalid', 'that folder is already among Heya\'s skills');
    bundle = bundleFromDir(real); origin = { kind: 'folder' }; uses = inspect(bundle);
  } else if ('github' in from && typeof from.github === 'string') {
    const got = await bundleFromGithub(parseGithubLink(from.github), h.fetch);
    bundle = got.bundle; origin = { kind: 'github', source: got.source }; uses = inspect(bundle);
  } else throw new SkillError('invalid', 'a skill comes from the store, a folder or a GitHub link');

  const replaces = replacesOf(skills, bundle.name, readCatalog(catalogFile(h), h.keys).catalog);
  const confirm: Confirm[] = [];
  if (uses.scripts.length > 0 || inspect(bundle).scripts.length > 0) confirm.push('scripts');
  if (origin.kind !== 'store') confirm.push('unsigned');
  if (replaces?.group === 'own') confirm.push('replace-own');
  if (replaces?.group === 'store' && replaces.changed) confirm.push('replace-changed');
  const made: Plan = {
    id: `p${randomBytes(8).toString('hex')}`, name: bundle.name, description: bundle.description, origin,
    files: bundle.files.map(file => ({ path: file.path, bytes: file.data.length })), bytes: bundle.files.reduce((sum, file) => sum + file.data.length, 0),
    uses, replaces, confirm,
  };
  const mark: Mark = { v: 1, origin, installedAt: new Date(h.now()).toISOString(), tree: treeDigest(bundle), ...(origin.kind === 'store' ? { uses } : {}) };
  const stage = join(ours(join(skills, '.staging')), made.id), into = join(stage, 'skill');
  mkdirSync(into, { recursive: true, mode: 0o700 });
  for (const file of bundle.files) {
    const target = join(into, ...file.path.split('/'));
    mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
    writeFileSync(target, file.data, { mode: file.exec ? 0o755 : 0o644, flag: 'wx' });
  }
  writeFileSync(join(into, '.heya.json'), JSON.stringify(mark), { mode: 0o600, flag: 'wx' });
  writeFileSync(join(stage, 'plan.json'), JSON.stringify(made), { mode: 0o600, flag: 'wx' });
  return made;
}

export function readPlan(h: Home, id: string): Plan {
  unmanaged(h);
  const staging = join(skillsDir(h.home), '.staging');
  const value = PLAN_ID.test(id) && plain(staging) && plain(join(staging, id)) && plain(join(staging, id, 'skill')) ? readJson(join(staging, id, 'plan.json')) as Plan | null : null;
  if (value === null || typeof value !== 'object' || value.id !== id || !validName(value.name) || !Array.isArray(value.confirm)) throw new SkillError('plan-gone', 'that preview is gone: look at the skill again');
  return value;
}

// Installs the very bytes the plan showed: no second download. confirmed must hold every
// item of plan.confirm ('needs-confirm' otherwise). Under the lock: a store skill the
// catalog has withdrawn since is refused, and so is a plan made when the skill it replaces
// was other than it is now; the old folder is renamed into.trash, the staged one renamed
// into place. Applying a plan twice: 'plan-gone'.
export function apply(h: Home, id: string, confirmed: Confirm[]): { name: SkillName } {
  const made = readPlan(h, id), skills = skillsDir(h.home);
  if (made.confirm.some(item => !confirmed.includes(item))) throw new SkillError('needs-confirm', `this skill needs the person's go-ahead first: ${made.confirm.join(', ')}`);
  return locked(skills, () => {
    const stage = join(skills, '.staging', id), staged = join(stage, 'skill'), mark = readMark(staged);
    if (!plain(join(skills, '.staging')) || !plain(stage) || !plain(staged) || !existsSync(join(stage, 'plan.json')) || !mark) throw new SkillError('plan-gone', 'that preview is gone: look at the skill again');
    if (treeDigest(bundleFromDir(staged, made.name)) !== mark.tree) throw new SkillError('integrity', 'the previewed files were changed; look at the skill again');
    const catalog = readCatalog(catalogFile(h), h.keys).catalog;
    if (mark.origin.kind === 'store' && (catalog?.withdrawn.some(item => item.name === made.name) || !catalog?.skills.some(item => item.name === made.name && mark.origin.kind === 'store' && item.sha256 === mark.origin.sha256)))
      throw new SkillError('unknown-skill', 'the store no longer offers this version; look at the skill again');
    if (JSON.stringify(replacesOf(skills, made.name, catalog)) !== JSON.stringify(made.replaces)) throw new SkillError('conflict', 'the skill of that name changed since the preview; look at it again');
    const target = join(skills, made.name), trash = join(skills, '.trash'), stamp = stampIn(trash, made.name, h.now());
    let moved: string | null = null;
    // A link (another tool's skill, one handed over) is moved as the link it is, never what
    // it points to: sweep puts it back if this stops before the new one is in place.
    if (made.replaces) { moved = join(trash, `${stamp}.replacing`); renameSync(target, moved); } else if (found(skills).filter(skill => !switchedOff(skills).has(fold(skill.name))).length >= MOST_SKILLS) throw new SkillError('conflict', `a session takes ${MOST_SKILLS} skills at most: switch one off or remove one first`);
    renameSync(staged, target);
    if (moved) renameSync(moved, join(trash, `${stamp}.replaced`));
    // What stood here may have been a borrowed link: its record goes with it. A record that
    // cannot be read is left alone rather than written over (the person mends or deletes it).
    const borrowed = readBorrowed(skills);
    if (borrowed.record.delete(made.name)) { delete borrowed.raw[made.name]; writeBorrowed(skills, borrowed.raw); }
    rmSync(stage, { recursive: true, force: true });
    return { name: made.name };
  });
}

// <name>-<ms> not yet taken in the trash under any ending (two changes within a millisecond, a clock set back).
function stampIn(trash: string, name: string, now: number): string {
  ours(trash);
  for (let at = now; ; at++) if (!['removed', 'replaced', 'replacing'].some(why => existsSync(join(trash, `${name}-${at}.${why}`)))) return `${name}-${at}`;
}

function existing(skills: string, name: string): Found {
  const skill = validName(name) ? found(skills).find(item => item.name === name) : undefined;
  if (!skill) throw new SkillError('unknown-skill', `there is no skill named ${String(name).slice(0, 64)}`);
  return skill;
}

// Heya's own: there is such a skill in the engine's folder, so no folder under
// <HEYA_HOME>/skills of that name is switchable or removable.
function isBuiltin(h: Home, name: string): boolean {
  const known = BUILTIN_SKILLS.find(own => fold(own) === fold(name));
  if (!h.builtin || !known) return false;
  try { return statSync(join(h.builtin, known, 'SKILL.md')).isFile(); } catch { return false; }
}
const refuseBuiltin = (h: Home, name: string): void => {
  if (isBuiltin(h, name)) throw new SkillError('builtin', `Heya's own skill ${String(name).slice(0, 64)} cannot be switched off or removed`);
};

// A blocked skill cannot be switched on ('blocked').
export function setEnabled(h: Home, name: SkillName, enabled: boolean): void {
  unmanaged(h);
  refuseBuiltin(h, name);
  const skills = skillsDir(h.home);
  locked(skills, () => {
    const skill = existing(skills, name), off = switchedOff(skills);
    if (enabled && skill.mark?.blocked !== undefined) throw new SkillError('blocked', `the store withdrew this skill: ${skill.mark.blocked}`);
    if (enabled) off.delete(fold(name)); else off.add(fold(name));
    writeOff(skills, off);
  });
}

// Into.trash for a week. A top-level symbolic link (an agent linked a skill of another
// tool): the link alone is removed, never what it points to.
export function remove(h: Home, name: SkillName): void {
  unmanaged(h);
  refuseBuiltin(h, name);
  const skills = skillsDir(h.home);
  locked(skills, () => {
    const skill = existing(skills, name);
    if (skill.link) unlinkSync(skill.dir);
    else {
      renameSync(skill.dir, join(skills, '.trash', `${stampIn(join(skills, '.trash'), name, h.now())}.removed`));
    }
    const off = switchedOff(skills), borrowed = readBorrowed(skills);
    if (borrowed.record.delete(name)) { delete borrowed.raw[name]; writeBorrowed(skills, borrowed.raw); }
    if (off.delete(fold(name))) writeOff(skills, off);
  });
}

// 给 Heya 用: a link under <HEYA_HOME>/skills to the folder another program keeps
// its skill in, recorded in.borrowed with that program. The folder itself is never moved,
// copied or written to. The same name here (any case) and the hundred a session takes are
// the rules every other way in follows.
export function borrow(h: Home, name: SkillName): void {
  unmanaged(h);
  // Heya's own names are never borrowed: a session takes them from the engine, and a link of
  // that name under Heya's skills would be a ghost (view leaves it out). Before validName,
  // which already calls them no SkillName, so that this says builtin and not unknown-skill.
  if (BUILTIN_SKILLS.some(own => fold(own) === fold(name))) throw new SkillError('builtin', `Heya's own skill ${String(name).slice(0, 64)} cannot be borrowed`);
  if (!validName(name)) throw new SkillError('unknown-skill', `there is no skill named ${String(name).slice(0, 64)}`);
  const skills = skillsDir(h.home);
  // A.borrowed that is there and cannot be read is not "nothing borrowed": writing over it
  // would drop records only the person can put back (as.adopted in adopt).
  if (!readBorrowed(skills).readable) throw borrowedUnreadable();
  locked(skills, () => {
    const borrowed = readBorrowed(skills);
    if (!borrowed.readable) throw borrowedUnreadable();
    let entries: string[] = [];
    try { entries = readdirSync(skills).map(fold); } catch { /* not made yet */ }
    if (entries.includes(fold(name))) throw new SkillError('conflict', `there is already a folder named ${name} among the skills`);
    const entry = elsewhereOf(h).find(item => item.name === name);
    if (!entry) throw new SkillError('unknown-skill', `there is no skill named ${name} in another program's skills`);
    const off = switchedOff(skills);
    if (found(skills).filter(skill => !off.has(fold(skill.name))).length >= MOST_SKILLS) throw new SkillError('conflict', `a session takes ${MOST_SKILLS} skills at most: switch one off or remove one first`);
    symlinkSync(entry.dir, join(skills, name));
    borrowed.record.set(name, entry.program);
    borrowed.raw[name] = entry.program;
    writeBorrowed(skills, borrowed.raw);
    if (off.delete(fold(name))) writeOff(skills, off);
  });
}

// True when the link at target points into one of another program's skills folders (the
// roots, or where a root really is when it is a link itself). A dangling link still says
// where it points; that is what is checked then.
function linkIntoElsewhere(target: string, roots: readonly ElsewhereRoot[]): boolean {
  let stated: string;
  try { stated = resolve(dirname(target), readlinkSync(target)); } catch { return false; }
  let real: string | null = null;
  try { real = realpathSync(target); } catch { /* dangling */ }
  return roots.some(root => {
    const bases = [resolve(root.dir)];
    try { const rootReal = realpathSync(root.dir); if (!bases.includes(rootReal)) bases.push(rootReal); } catch { /* gone: its path stands */ }
    return bases.some(base => (stated === base || stated.startsWith(base + sep)) || (real !== null && (real === base || real.startsWith(base + sep))));
  });
}

// 不给 Heya 用: the link alone goes, and its record; the folder it points to stays
// where the other program keeps it. Anything that is no longer that link is not ours to delete.
export function unborrow(h: Home, name: SkillName): void {
  unmanaged(h);
  const skills = skillsDir(h.home);
  if (!readBorrowed(skills).readable) throw borrowedUnreadable();
  locked(skills, () => {
    const borrowed = readBorrowed(skills);
    if (!borrowed.readable) throw borrowedUnreadable();
    if (!borrowed.record.has(name)) throw new SkillError('unknown-skill', `there is no skill named ${String(name).slice(0, 64)} borrowed from another program`);
    const target = join(skills, name);
    let link = false;
    try { link = lstatSync(target).isSymbolicLink(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    // The link alone, and only when it still points into another program's skills folder: a
    // link the person made to somewhere else (or a folder that took its place) is not ours.
    if (link && !linkIntoElsewhere(target, h.elsewhere ?? [])) throw new SkillError('conflict', 'what is there now is not the link Heya made; it was left alone');
    if (link) unlinkSync(target);
    else if (existsSync(target)) throw new SkillError('conflict', 'what is there now is not the link Heya made; it was left alone');
    borrowed.record.delete(name);
    delete borrowed.raw[name];
    writeBorrowed(skills, borrowed.raw);
    const off = switchedOff(skills);
    if (off.delete(fold(name))) writeOff(skills, off);
  });
}

// Store skills with a newer version in the cached catalog, as plans (apply each).
export async function planUpdates(h: Home, names?: SkillName[]): Promise<Plan[]> {
  const due = view(h).installed.filter(skill => skill.update !== null && (names === undefined || names.includes(skill.name)));
  const plans: Plan[] = [];
  for (const skill of due) plans.push(await plan(h, { store: skill.name }));
  return plans;
}

// At daemon start and before every plan, under the lock: staging older than an hour and
// trash older than a week go; a skill that is gone while.trash holds the copy an update
// was moving away comes back (the update did not happen); names switched off that are no
// longer there are forgotten; what the catalog withdraws with block is switched off and
// marked, and unmarked once the catalog lets go of it (it stays off until switched on).
export function sweep(h: Home): void {
  unmanaged(h);
  const skills = skillsDir(h.home);
  locked(skills, () => {
    const now = h.now(), staging = join(skills, '.staging'), trash = join(skills, '.trash');
    const old = (path: string, age: number): boolean => { try { return now - lstatSync(path).mtimeMs > age; } catch { return false; } };
    for (const dir of [staging, trash]) ours(dir);
    for (const id of readdirSync(staging)) if (old(join(staging, id), STAGING_MS)) rmSync(join(staging, id), { recursive: true, force: true });
    for (const item of readdirSync(trash).sort()) {
      const moving = /^(.+)-\d+\.replacing$/.exec(item);
      if (moving) {
        const target = join(skills, moving[1]!);
        if (existsSync(target)) renameSync(join(trash, item), join(trash, item.replace(/\.replacing$/, '.replaced')));
        else renameSync(join(trash, item), target);
      } else {
        // The time is in the name: renaming a folder does not touch its own modification time.
        const at = /-(\d+)\.(?:removed|replaced)$/.exec(item);
        if (!at || now - Number(at[1]) > TRASH_MS) rmSync(join(trash, item), { recursive: true, force: true });
      }
    }
    const here = found(skills), off = switchedOff(skills), before = JSON.stringify([...off].sort());
    for (const name of off) if (!here.some(skill => fold(skill.name) === name)) off.delete(name);
    // A borrowed record whose link is gone (removed by hand, replaced by a folder) describes
    // nothing any more.
    const borrowed = readBorrowed(skills), borrowedBefore = JSON.stringify([...borrowed.record.keys()].sort());
    for (const name of [...borrowed.record.keys()]) if (!here.some(skill => skill.name === name && skill.link)) { borrowed.record.delete(name); delete borrowed.raw[name]; }
    if (JSON.stringify([...borrowed.record.keys()].sort()) !== borrowedBefore) writeBorrowed(skills, borrowed.raw);
    const catalog = readCatalog(catalogFile(h), h.keys).catalog;
    if (catalog) for (const skill of here) {
      if (skill.mark?.origin.kind !== 'store') continue;
      const block = catalog.withdrawn.find(item => item.name === skill.name && item.block);
      if (block && skill.mark.blocked !== block.reason) { writeAtomic(join(skill.dir, '.heya.json'), JSON.stringify({ ...skill.mark, blocked: block.reason })); off.add(fold(skill.name)); }
      else if (block) off.add(fold(skill.name));
      else if (skill.mark.blocked !== undefined) { const { blocked: _, ...rest } = skill.mark; writeAtomic(join(skill.dir, '.heya.json'), JSON.stringify(rest)); }
    }
    if (JSON.stringify([...off].sort()) !== before) writeOff(skills, off);
  });
}
