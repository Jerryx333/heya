import { shortcutCli } from './mac-shortcuts.ts';
import { callName } from '../agent/personal.ts';
// This Mac's own Heya settings: the theme and the crash-report answer live in
// ~/.config/heya beside the App (apps/desktop/ui_settings_theme.go, internal/report), not in
// heya. A command writes the same files the same way (whole, renamed into place); the App
// looks at them every two seconds and takes a change at once. HEYA_CONFIG_DIR: tests.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PERMISSIONS } from '../setup/privacy.ts';
export const THEMES = { warm: '暖色', indigo: '靛蓝', mist: '雾色', slate: '岩灰', mono: '黑白', orchestra: '夜紫', purplegold: '紫金', pumpkin: '南瓜灯', potion: '魔药', bloodmoon: '血月', abyss: '深海', christmas: '圣诞' } as const;
// Themes with no light look: Heya stays dark in them whatever the mode says.
const DARK_ONLY: readonly string[] = ['紫金', '南瓜灯', '魔药', '血月', '深海', '圣诞'];
const shownMode = (theme: string, mode: typeof MODES[number]) => DARK_ONLY.includes(theme) ? '始终深色' : { system: '跟随系统', light: '亮色', dark: '暗色' }[mode];
export const MODES = ['system', 'light', 'dark'] as const;
export const LANGUAGES = { system: '跟随 macOS', 'zh-Hans': '简体中文', en: 'English' } as const;
type Theme = keyof typeof THEMES;
export const macDir = () => process.env.HEYA_CONFIG_DIR ?? join(homedir(), '.config', 'heya');
const dir = macDir;
const read = (name: string) => { try { return readFileSync(join(dir(), name), 'utf8').trim(); } catch { return ''; } };
export function writeMacFile(name: string, text: string | null): void {
  const path = join(dir(), name);
  if (text === null) { rmSync(path, { force: true }); return; }
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const temp = `${path}.heya-${process.pid}`;
  try { writeFileSync(temp, `${text}\n`, { mode: 0o600 }); renameSync(temp, path); } finally { rmSync(temp, { force: true }); }
}
export function readMacLocal(): { theme: string; mode: typeof MODES[number]; crashReports: 'on' | 'off' | 'ask'; openInTerminal: boolean; assistantName: string } {
  const theme = read('theme') as Theme, mode = read('appearance'), crash = read('crash-reports');
  let openInTerminal = false;
  try { openInTerminal = JSON.parse(read('task-page.json') || '{}')?.showTerminal === true; } catch { /* Hidden, as Heya reads it. */ }
  const name = read('assistant-name');
  return { theme: THEMES[theme] ?? THEMES.warm, mode: mode === 'light' || mode === 'dark' ? mode : 'system', crashReports: crash === 'on' || crash === 'off' ? crash : 'ask', openInTerminal,
    assistantName: validAssistantName(name) ? name.trim() || 'Heya' : 'Heya' };
}

export function validAssistantName(name: string): boolean {
  return [...name.trim()].length <= 40 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name);
}

export type Io = { out(line: string): void; err(line: string): void };
// `heya app theme [<配色>] [--mode system|light|dark]`, `heya app language [system|zh-Hans|en]`, `heya app crash-reports on|off|ask`.
export function macLocalCli(args: string[], io: Io): number {
  if (args[0] === 'shortcut') return shortcutCli(args.slice(1), io, () => read('shortcuts.json'), text => writeMacFile('shortcuts.json', text));
  const fail = (text: string) => { io.err(`app: ${text}`); return 1; };
  if (args[0] === 'assistant-name') {
    if (args.length > 2) return fail('用法 heya app assistant-name [<名字>]（空字符串恢复 Heya）');
    if (args.length === 2) {
      const name = args[1]!;
      if (!validAssistantName(name)) return fail('助手名字须为单行，最多 40 个字符，不能含控制字符');
      try { writeMacFile('assistant-name', name.trim() || null); } catch { return fail('助手名字保存失败'); }
    }
    io.out(readMacLocal().assistantName);
    return 0;
  }
  if (args[0] === 'theme') {
    let theme: string | undefined, mode: string | undefined;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--mode' && mode === undefined && (MODES as readonly string[]).includes(args[i + 1] ?? '')) mode = args[++i];
      else if (theme === undefined && Object.hasOwn(THEMES, args[i]!)) theme = args[i];
      else return fail(`用法 heya app theme [${Object.keys(THEMES).join('|')}] [--mode system|light|dark]`);
    }
    if (theme === undefined && mode === undefined) { const now = readMacLocal(); io.out(`${now.theme}，${shownMode(now.theme, now.mode)}`); return 0; }
    if (theme !== undefined) writeMacFile('theme', theme);
    if (mode !== undefined) writeMacFile('appearance', mode === 'system' ? null : mode);
    const now = readMacLocal();
    io.out(`这台 Mac 的 Heya 换成${now.theme}，${shownMode(now.theme, now.mode)}（开着的话两秒内就换）`);
    return 0;
  }
  if (args[0] === 'language' && args.length <= 2 && (args.length === 1 || Object.hasOwn(LANGUAGES, args[1]!))) {
    // Heya reads the file as apps/desktop/language.go writes it: a tag, or no file to follow macOS.
    if (args.length === 2) writeMacFile('language', args[1] === 'system' ? null : args[1]!);
    const now = read('language');
    const name = LANGUAGES[Object.hasOwn(LANGUAGES, now) && now !== 'system' ? now as keyof typeof LANGUAGES : 'system'];
    io.out(args.length === 1 ? name : `这台 Mac 的 Heya 语言换成${name}（开着的话两秒内就换）`);
    return 0;
  }
  const pageSwitch = args[0] === 'task-page' && args.length === 3 ? ({ 'open-in-terminal': ['show', 'hide', 'showTerminal'] } as const)[args[1] as 'open-in-terminal'] : undefined;
  if (pageSwitch && (args[2] === pageSwitch[0] || args[2] === pageSwitch[1])) {
    // The file also keeps the task page's other choices (the header folded, the other switch): those stay.
    let prefs: Record<string, unknown> = {};
    try { const parsed = JSON.parse(read('task-page.json') || '{}'); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) prefs = parsed; } catch { /* Heya reads a broken one as the default too. */ }
    if (args[2] === pageSwitch[0]) prefs[pageSwitch[2]] = true; else delete prefs[pageSwitch[2]];
    writeMacFile('task-page.json', Object.keys(prefs).length ? JSON.stringify(prefs) : null);
    io.out({ show: '任务页顶上显示 Open in Terminal 了', hide: '任务页不再显示 Open in Terminal' }[args[2] as 'show' | 'hide']);
    return 0;
  }
  if (args[0] === 'crash-reports' && args.length === 2 && ['on', 'off', 'ask'].includes(args[1]!)) {
    writeMacFile('crash-reports', args[1] === 'ask' ? null : args[1]!);
    io.out({ on: '以后 Heya 崩溃时自动把报告发给作者', off: '以后不发崩溃报告', ask: '以后崩溃了再问' }[args[1] as 'on' | 'off' | 'ask']);
    return 0;
  }
  return fail('用法 heya app theme … | heya app language [system|zh-Hans|en] | heya app task-page open-in-terminal show|hide | heya app crash-reports on|off|ask');
}

// `heya privacy open <项>`: System Settings at that page. Only the person can tick the box.
const PANES: Record<string, string> = { 'full-disk': 'Privacy_AllFiles', screen: 'Privacy_ScreenCapture', accessibility: 'Privacy_Accessibility' };
export function openPrivacyPane(which: string, io: Io, run = (url: string) => spawnSync('/usr/bin/open', [url], { stdio: 'ignore' }).status): number {
  const pane = PANES[which];
  if (!pane || !PERMISSIONS.some(([, , id]) => id === pane)) { io.err(`privacy: 用法 heya privacy open ${Object.keys(PANES).join('|')}`); return 1; }
  if (run(`x-apple.systempreferences:com.apple.preference.security?${pane}`) !== 0) { io.err('privacy: 打不开系统设置'); return 1; }
  io.out(`已打开系统设置的「${PERMISSIONS.find(([, , id]) => id === pane)![1]}」。请${callName()}把 Heya 和任务会话的程序打上勾（Heya 设置 → 权限 里有拖拽小窗帮忙），打完再跑 heya privacy 查一遍。`);
  return 0;
}
