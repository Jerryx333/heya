import { callName } from './personal.ts';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
// Skills on Heya for friends (decided). The owner's heya whitelists skills of
// ~/.claude/skills by name (agent.skills); a friend has neither that directory's worth of
// skills nor a way to edit the config. So the daemon that runs from Heya's engine gives its
// sessions two more sources, and tells the agent where they are:
// - Heya's own, shipped in the engine beside src/ (skills/heya-use: how to use Heya, and
//   how to make a skill or a tool here; skills/english-course: building an English course);
// - whatever is under <HEYA_HOME>/skills: the agent writes a folder with a SKILL.md there
//   when the friend asks, and the next session has it. No whitelist, no restart.
// The owner's heya took neither until 2026-11-12; since then it takes
// the second too, and its whitelisted skills are handed over there (adoptedNames).

// Heya's own, by name: only these are taken from the engine's skills directory.
export const BUILTIN_SKILLS = ['heya-use', 'english-course'];
export const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// As many as agent.skills allows.
const MOST = 100;

// The directory of a skill, links followed, or null: no SKILL.md file in it.
function skillDir(path: string): string | null {
  try {
    const real = realpathSync(path);
    return statSync(join(real, 'SKILL.md')).isFile() ? real : null;
  } catch { return null; }
}

// The names switched off on Heya's skills page, in lower case: <own>/.off, a JSON
// list written by src/skills/home.ts. No file, or one that cannot be read: none.
export function switchedOff(own: string): Set<string> {
  try {
    const value: unknown = JSON.parse(readFileSync(join(own, '.off'), 'utf8'));
    return new Set(Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string').map(name => name.toLowerCase()) : []);
  } catch { return new Set(); }
}

// The names of agent.skills handed over to the skills page: each
// was linked under own once (src/skills/home.ts adopt), and from then on the page says
// whether a session has it: a link removed there stays removed. <own>/.adopted, a JSON list.
export function adoptedNames(own: string): Set<string> {
  try {
    const value: unknown = JSON.parse(readFileSync(join(own, '.adopted'), 'utf8'));
    return new Set(Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : []);
  } catch { return new Set(); }
}

// Name → real directory of the skills a session gets from the skills page: the ones under
// own (in name order, the first MOST of those not switched off; Heya's names are not
// theirs to take, nor count), then Heya's built-in ones (builtin null on the owner's heya:
// none).
export function heyaSkills(own: string, builtin: string | null): Map<string, string> {
  const found = new Map<string, string>();
  let names: string[] = [];
  const off = switchedOff(own);
  try { names = readdirSync(own).filter(name => SKILL_NAME.test(name) && !BUILTIN_SKILLS.includes(name) && !off.has(name.toLowerCase())).sort(); } catch { /* none made yet */ }
  for (const name of names) {
    if (found.size >= MOST) break;
    const real = skillDir(join(own, name));
    if (real) found.set(name, real);
  }
  for (const name of BUILTIN_SKILLS) {
    const real = builtin === null ? null : skillDir(join(builtin, name));
    if (real) found.set(name, real);
  }
  return found;
}

// Where the sessions' skills are linked (<HEYA_HOME>/agent/plugin/skills) once the daemon
// runs from Heya's engine; null on the owner's heya, whose agent hears nothing of this.
let linked: string | null = null;
export function setHeyaSkills(pluginSkills: string | null): void { linked = pluginSkills; }
export const heyaSkillsOn = (): boolean => linked !== null;

const HOW = () => `${callName()}要加技能、加工具、改 Heya 的设置（加模型、换检查的 AI、暂停 AI、换主题这类）、让你以后都按某套做法办，或问 Heya 能做什么、怎么用时，先看 heya-use 技能再动手；用户要做一门英语课时先看 english-course 技能。技能列表里没有它们（Codex 就没有）时，读 \`${linked}/heya-use/SKILL.md\`，做英语课读 \`${linked}/english-course/SKILL.md\`；同一目录下其余文件夹是这台 Mac 上已有的技能，名字和手上的事沾边就先读它的 SKILL.md。`;

// The main session's section.
export function skillsPersona(): string {
  return linked === null ? '' : `
## Heya 的技能
- ${HOW()}
`;
}

// The task's line.
export const skillsTaskLine = (): string => `这台 Mac 上的是 Heya 朋友版：${HOW()}`;
