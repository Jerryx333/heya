// Mac shortcut contract, matching shortcuts.go and
// mygo's internal/accelerator parser on darwin. No daemon or OS registration.
export const SHORTCUTS = [
  { id: 'newTask', name: '新任务', key: 'CmdOrCtrl+N' },
  { id: 'nextNeeds', name: '下一件等你的事', key: 'CmdOrCtrl+J' },
  { id: 'highlights', name: '要事', key: 'CmdOrCtrl+1' },
  { id: 'today', name: '要事 · 今天', key: 'CmdOrCtrl+2' },
  { id: 'english', name: 'English', key: 'CmdOrCtrl+E' },
  { id: 'openHeya', name: '打开 Heya', key: 'CmdOrCtrl+0' },
  { id: 'search', name: '搜索', key: 'CmdOrCtrl+K' },
  { id: 'findInConversation', name: '在对话中查找', key: 'CmdOrCtrl+F' },
  { id: 'settings', name: '设置', key: 'CmdOrCtrl+,' },
  { id: 'globalOpenHeya', name: '全局打开 Heya', key: 'Alt+A' },
] as const;
type Values = Record<string, string>;
const definition = (id: string) => SHORTCUTS.find(item => item.id === id);
export const shortcutValue = (values: Values, id: string): string => values[id] ?? definition(id)?.key ?? '';
const named = 'Space Tab CapsLock NumLock ScrollLock Backspace Delete Insert Enter Up Down Left Right Home End PageUp PageDown Escape VolumeUp VolumeDown VolumeMute MediaNextTrack MediaPreviousTrack MediaStop MediaPlayPause PrintScreen NumDec NumAdd NumSub NumMult NumDiv'.split(' ');
const aliases: Readonly<Record<string, string>> = { plus: 'Plus', del: 'Delete', ins: 'Insert', return: 'Enter', esc: 'Escape' };
const modifiers = new Map([
  ...['command', 'cmd', 'super', 'meta', 'win', 'commandorcontrol', 'cmdorctrl'].map(key => [key, 1] as const),
  ...['control', 'ctrl'].map(key => [key, 2] as const),
  ...['alt', 'option', 'altgr'].map(key => [key, 4] as const), ['shift', 8] as const,
]);
function invalid(): never { throw new Error('按键写法无效'); }
export function parseShortcut(raw: string): { key: string; mods: number } {
  if (/[\p{Cc}\p{Cf}\p{Cs}]/u.test(raw)) invalid();
  let parts = raw.split('+');
  if (raw.endsWith('++')) parts = [...parts.slice(0, -2), '+'];
  if (raw === '+') parts = ['+'];
  let mods = 0;
  for (const part of parts.slice(0, -1)) {
    const mod = modifiers.get(part.trim().toLowerCase());
    if (mod === undefined) invalid();
    mods |= mod;
  }
  const input = parts.at(-1)!.trim(), lower = input.toLowerCase();
  // One printable ASCII character, as shortcuts.go takes.
  let key = [...input].length === 1 ? (/^[\x21-\x7e]$/.test(input) ? input.toUpperCase() : undefined) :
    named.find(name => name.toLowerCase() === lower) ?? (Object.hasOwn(aliases, lower) ? aliases[lower] : undefined);
  if (/^f([1-9]|1\d|2[0-4])$/.test(lower)) key = lower.toUpperCase();
  if (/^num\d$/.test(lower)) key = `Num${lower.slice(3)}`;
  if (!key) invalid();
  if (key === '+') key = 'Plus';
  const prefixes = ['CmdOrCtrl', 'Ctrl', 'Alt', 'Shift'].filter((_, i) => mods & (1 << i));
  return { key: [...prefixes, key].join('+'), mods };
}

// macOS keeps these for every app; shortcuts.go has the same list.
const RESERVED = new Set(['CmdOrCtrl+Q', 'CmdOrCtrl+W', 'CmdOrCtrl+H', 'CmdOrCtrl+Alt+H', 'CmdOrCtrl+M', 'CmdOrCtrl+C', 'CmdOrCtrl+V',
  'CmdOrCtrl+X', 'CmdOrCtrl+A', 'CmdOrCtrl+Z', 'CmdOrCtrl+Shift+Z', 'CmdOrCtrl+Tab', 'CmdOrCtrl+Space', 'CmdOrCtrl+`']);

export function validShortcuts(values: unknown): Values {
  if (!values || typeof values !== 'object' || Array.isArray(values)) invalid();
  for (const [id, key] of Object.entries(values)) if (!definition(id) || typeof key !== 'string' || !key) invalid();
  const result: Values = {}, seen = new Map<string, string>();
  for (const item of SHORTCUTS) {
    const { key, mods } = parseShortcut(shortcutValue(values as Values, item.id));
    // Any of ⌘ ⌃ ⌥, menu or global, as shortcuts.go.
    if (!(mods & 7)) throw new Error('至少要带 ⌘、⌃ 或 ⌥ 其中一个');
    if (RESERVED.has(key)) throw new Error('这是 macOS 系统保留的快捷键');
    const other = seen.get(key);
    if (other) throw new Error(`已被『${other}』使用`);
    seen.set(key, item.name);
    if (key !== item.key) result[item.id] = key;
  }
  return result;
}

export function readShortcuts(text: string): Values {
  try { return validShortcuts(yieldNewDefaults(JSON.parse(text))); } catch { return {}; }
}

// 今天's ⌘2 came after a file could give ⌘2 to something else ( 第 1 批): 今天 takes the first
// free of ⌘⌥2, ⌘⇧2, ⌘⌥⇧2 and ⌃⌥2 rather than the whole file being refused, as shortcuts.go's yieldNewDefaults.
function yieldNewDefaults(values: unknown): unknown {
  if (!values || typeof values !== 'object' || Array.isArray(values) || 'today' in values) return values;
  const taken = new Set<string>();
  for (const value of Object.values(values)) { try { taken.add(parseShortcut(String(value)).key); } catch { /* validShortcuts says */ } }
  for (const alt of ['CmdOrCtrl+2', 'CmdOrCtrl+Alt+2', 'CmdOrCtrl+Shift+2', 'CmdOrCtrl+Alt+Shift+2', 'Ctrl+Alt+2']) {
    if (!taken.has(parseShortcut(alt).key)) return alt === 'CmdOrCtrl+2' ? values : { ...values, today: alt };
  }
  return values;
}

export function shortcutCli(args: string[], io: { out(line: string): void; err(line: string): void },
  read: () => string, write: (text: string) => void): number {
  const fail = (text: string) => { io.err(`app shortcut: ${text}`); return 1; };
  const [action, id, raw] = args;
  const values = readShortcuts(read());
  if (action === 'list' && args.length === 1) {
    for (const item of SHORTCUTS) io.out(`${item.id}\t${item.name}\t${shortcutValue(values, item.id)}\t${item.key}`);
    return 0;
  }
  if (!((action === 'set' && args.length === 3) || (action === 'reset' && args.length <= 2)))
    return fail('用法 heya app shortcut list | set <id> <按键> | reset [<id>]');
  if (id !== undefined && !definition(id)) return fail('未知快捷键 id，请先运行 heya app shortcut list');
  let next: Values = { ...values };
  try {
    if (action === 'reset' && id === undefined) next = {};
    else {
      const { key } = parseShortcut(action === 'set' ? raw! : definition(id!)!.key);
      const other = SHORTCUTS.find(item => item.id !== id && shortcutValue(values, item.id) === key);
      if (other) return fail(`已被『${other.name}』使用`);
      next[id!] = key;
    }
    next = validShortcuts(next);
  } catch (error) { return fail(error instanceof Error ? error.message : '按键写法无效'); }
  try { write(JSON.stringify(next)); } catch { return fail('快捷键保存失败'); }
  io.out('快捷键已保存（Heya 开着时两秒内应用；全局键被占用时保留原键，详见设置 → 快捷键）');
  return 0;
}
