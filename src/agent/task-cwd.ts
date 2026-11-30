import { existsSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { taskLogical, type Store } from '../store/index.ts';
import { finishSnapshot, prepareSnapshot } from './changes.ts';

// Where a new task works when nobody chose a directory (老板  同意、 落地):
// from what the task says, only when sure; otherwise the shared task directory.
// Cheap rules only: a path it names, or the name of a project the owner works on.
// `by`: what gave it away, recorded on the task (agent_tasks.cwdAuto).
export type CwdGuess = { cwd: string; by: 'path' | 'name' };
export type CwdProject = { name: string; path: string };
// `home`: the owner's home; paths outside it, hidden ones at its top (~/.heya,
// ~/.claude, …) and heya's state directory never count.
export type CwdHints = { home: string; heyaHome: string; defaultCwd: string; projects: readonly CwdProject[] };

// Names that are words too, or say nothing about one project.
const VAGUE = new Set(['ai', 'app', 'apps', 'code', 'docs', 'test', 'tests', 'src', 'ref', 'me', 'tmp', 'web', 'api', 'main', 'tasks', 'agent', 'home', 'ideas', 'open', 'oss', 'linshi']);
// A path as people write it: ~/… or /…, up to a space, a quote or Chinese punctuation.
const PATH = /(?<![\w.~\/-])(~\/|\/)[^\s`'"<>()（）「」『』【】，。、；：！？*|\[\]{}]+/g;

const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };
const inside = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);
const hidden = (path: string, home: string): boolean => !path.startsWith(`${home}/`) || path.slice(home.length + 1).startsWith('.');

// The repository a path is in (the first directory up holding.git), else the
// known project it is in; undefined when neither, or when it is no place for a task.
function rootOf(raw: string, hints: CwdHints, known: readonly string[]): string | undefined {
  const home = real(hints.home);
  const bare = raw.replace(/[.,:;!?…]+$/, '');
  let path = resolve(bare.startsWith('~/') ? join(hints.home, bare.slice(2)) : bare);
  if (path.startsWith(`${hints.home}/`)) path = home + path.slice(hints.home.length);
  if (hidden(path, home)) return;
  // What is there of it: a file stands for its directory.
  while (path !== home && !existsSync(path)) path = dirname(path);
  try { if (!statSync(path).isDirectory()) path = dirname(path); } catch { return; }
  path = real(path);
  if (hidden(path, home)) return;
  for (let dir = path; dir.startsWith(`${home}/`); dir = dirname(dir))
    if (existsSync(join(dir, '.git'))) return dir;
  return known.filter(dir => inside(path, dir)).sort((a, b) => b.length - a.length)[0];
}

// The one directory with the most mentions; none on a tie.
function top(counts: Map<string, number>): string | undefined {
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  return ranked.length && (ranked.length === 1 || ranked[0]![1] > ranked[1]![1]) ? ranked[0]![0] : undefined;
}

// `title`: a project it names counts only here (a body names tools and other
// projects in passing: 「用 chrome-use 登录」); a path counts anywhere. A path
// and a name that disagree, or two places named as often, leave it undecided.
export function guessTaskCwd(title: string, prompt: string, hints: CwdHints): CwdGuess | undefined {
  const blocked = [hints.heyaHome, hints.defaultCwd].map(real), home = real(hints.home);
  // Only a directory under the owner's home and not hidden in it, symlinks resolved; never heya's own.
  const ok = (dir: string) => !hidden(dir, home) && !blocked.some(root => inside(dir, root) || inside(root, dir));
  const all = hints.projects.map(project => ({ name: project.name, path: real(project.path) })).filter(project => ok(project.path));
  // A folder holding projects (~/code/ai) is none of them.
  const projects = all.filter(project => !all.some(other => other.path.startsWith(`${project.path}/`)));
  const known = projects.map(project => project.path);
  const paths = new Map<string, number>();
  for (const match of `${title}\n${prompt}`.matchAll(PATH)) {
    const dir = rootOf(match[0], hints, known);
    if (dir && ok(dir)) paths.set(dir, (paths.get(dir) ?? 0) + 1);
  }
  const byPath = top(paths);
  // Each name of a project, unless the same name means several directories.
  const named = new Map<string, Set<string>>();
  for (const project of projects) {
    for (const name of new Set([project.name.toLowerCase(), basename(project.path).toLowerCase()])) {
      if (Array.from(name).length < 3 || VAGUE.has(name)) continue;
      (named.get(name) ?? named.set(name, new Set()).get(name)!).add(project.path);
    }
  }
  // A name as a word of its own: not inside a longer name (app in app-server) or a path.
  const names = new Map<string, number>(), lower = title.toLowerCase();
  for (const [name, dirs] of named) {
    if (dirs.size !== 1) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const hits = lower.match(new RegExp(`(?<![\\p{L}\\p{N}_./~-])${escaped}(?![\\p{L}\\p{N}_-])`, 'gu'))?.length ?? 0;
    const dir = [...dirs][0]!;
    if (hits) names.set(dir, (names.get(dir) ?? 0) + hits);
  }
  const byName = top(names);
  // Names named as often are a tie too: no telling which.
  if (names.size && !byName) return;
  if (byPath) return byName && byName !== byPath ? undefined : { cwd: byPath, by: 'path' };
  // Paths that tie: the title may name one of them.
  return byName && (!paths.size || paths.has(byName)) ? { cwd: byName, by: 'name' } : undefined;
}

// The projects a task may be meant for: the owner's project cards and the
// directories tasks worked in (scanning ~/code for every repository named too
// many tools in passing,  replay).
export function cwdProjects(store: Pick<Store, 'projects' | 'agentTaskDirs'>, home: string): CwdProject[] {
  const out: CwdProject[] = [];
  for (const card of store.projects()) {
    // Kept as ~/… (store projectPath); another Mac's (`<machine>:~/…`) is not here.
    const path = card.path.startsWith('~/') ? join(home, card.path.slice(2)) : card.path;
    if (isAbsolute(path) && existsSync(path)) out.push({ name: card.name, path });
  }
  for (const dir of store.agentTaskDirs()) if (existsSync(dir)) out.push({ name: basename(dir), path: dir });
  // Each directory once under each of its names.
  const seen = new Set<string>();
  return out.filter(project => { const key = `${project.name.toLowerCase()}\0${real(project.path)}`; return !seen.has(key) && !!seen.add(key); });
}

// A directory a task on this Mac may work in; an error is a fixed code, never echoing input.
// Not inside heya's state directory (the main session's home carries the main
// persona), except the shared task directory.
// `~/…` is under this Mac's home: Heya on another Mac sends a folder picked
// under its own home that way, so it lands on the same folder here.
export function checkTaskCwd(cwd: unknown, defaultCwd: string, heyaHome?: string, home = homedir()): { cwd: string } | { error: string } {
  if (typeof cwd === 'string' && (cwd === '~' || cwd.startsWith('~/'))) cwd = join(home, cwd.slice(1));
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || /[\0\r\n]/.test(cwd)) return { error: 'cwd' };
  try {
    const directory = realpathSync(cwd);
    if (!statSync(directory).isDirectory()) return { error: 'cwd' };
    const within = (root: string) => inside(directory, realpathSync(root));
    if (heyaHome !== undefined && within(heyaHome) && !within(defaultCwd)) return { error: 'cwd-private' };
    return { cwd: directory };
  } catch { return { error: 'cwd' }; }
}

// The owner moves an open task on this Mac to another directory (Heya's task
// page): what heya guessed, or what was given. Its session cannot follow
// (Claude Code keeps a conversation per directory), so it ends before the next
// turn and the next one starts there, told what the task is (taskRebrief); the
// task's changes count from the move.
export type TaskMove = { cwd: string; changed: boolean; restart: boolean };
export function moveTaskCwd(store: Store, home: string, id: number, cwd: unknown, defaultCwd: string, now: number): TaskMove | { error: string } {
  const task = store.agentTask(id);
  if (!task) return { error: 'not-found' };
  if (task.status !== 'running' && task.status !== 'idle') return { error: 'task-state' };
  if (task.machine) return { error: 'task-machine' };
  const checked = checkTaskCwd(cwd, defaultCwd, home);
  if ('error' in checked) return checked;
  const session = store.currentAgentSession(taskLogical(id));
  const moved = checked.cwd !== real(task.cwd);
  if (!moved && !task.cwdAuto) return { cwd: checked.cwd, changed: false, restart: false };
  const prepared = moved ? prepareSnapshot(store, home, checked.cwd, now) : undefined;
  if (!store.moveAgentTask(id, checked.cwd, now)) {
    if (prepared?.directory) rmSync(prepared.directory, { recursive: true, force: true });
    return { error: 'task-state' };
  }
  if (prepared) finishSnapshot(store, home, id, prepared, now);
  const restart = moved && !!session && session.cwd !== checked.cwd;
  if (restart) store.setAgentSessionOptions(session!.id, { pendingAction: 'new' });
  return { cwd: checked.cwd, changed: true, restart };
}
