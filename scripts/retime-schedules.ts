import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { readConfig } from '../src/config/index.ts';

type RuleChange = { id: number; before: string; after: string };
type Manifest = { home: string; configBackup: string; rules: RuleChange[] };
type Edit = { start: number; end: number; before: string; after: string };
type TextChange = Pick<Edit, 'before' | 'after'>;

function fail(message: string): never {
  throw new Error(message);
}

function list(value: string | undefined): string[] {
  const items = value?.split(',') ?? [];
  if (items.some(item => !item) || new Set(items).size !== items.length) fail('列表包含空值或重复项');
  return items;
}

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayMinutes = 1440;
const mod = (value: number, base: number) => ((value % base) + base) % base;

function clock(value: string, minutes: number) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/.exec(value);
  if (!match) fail('钟点格式无效');
  const total = Number(match[1]) * 60 + Number(match[2]) + minutes;
  const time = mod(total, dayMinutes);
  const pad = (n: number) => String(n).padStart(2, '0');
  return { time: `${pad(Math.floor(time / 60))}:${pad(time % 60)}${match[3] ?? ''}`, day: Math.floor(total / dayMinutes) };
}

function shiftRule(raw: string, minutes: number): string {
  const rule: Record<string, unknown> = JSON.parse(raw);
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) fail('规则无效');
  if (Object.hasOwn(rule, 'after')) fail('不支持 after 规则');
  const entries = Object.entries(rule);
  const [kind, value] = entries[0] ?? [];
  if (entries.length !== 1 || typeof value !== 'string') fail('规则无效');
  if (kind === 'daily' || kind === 'weekdays') return JSON.stringify({ [kind]: clock(value, minutes).time });
  if (kind === 'weekly') {
    const day = weekdays.indexOf(value.slice(0, 3));
    if (day < 0 || value[3] !== ' ') fail('每周规则无效');
    const shifted = clock(value.slice(4), minutes);
    return JSON.stringify({ weekly: `${weekdays[mod(day + shifted.day, 7)]} ${shifted.time}` });
  }
  if (kind === 'at' && /^\d{4}-\d{2}-\d{2} /.test(value)) {
    const date = value.slice(0, 10);
    const midnight = new Date(date + 'T00:00:00Z');
    if (!Number.isFinite(+midnight) || midnight.toISOString().slice(0, 10) !== date) fail('日期无效');
    const shifted = clock(value.slice(11), minutes);
    midnight.setUTCDate(midnight.getUTCDate() + shifted.day);
    const next = midnight.toISOString().split('T')[0];
    if (next.length !== 10) fail('调整后日期超出范围');
    return JSON.stringify({ at: `${next} ${shifted.time}` });
  }
  return fail('规则无效');
}

// JSON.parse validates the document first. Walk its tokens to locate each exact
// source member by path, including duplicate properties hidden by JSON.parse.
function configMembers(source: string) {
  const tokens = [...source.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\]:,]|[^\s{}\[\]:,"]+/g)];
  const members = new Map<string, Edit[]>();
  let index = 0;
  function visit(path: (string | number)[]) {
    const token = tokens[index++][0];
    if (token !== '{' && token !== '[') return;
    const object = token === '{';
    for (let item = 0; !['}', ']'].includes(tokens[index][0]); item++) {
      if (item) index++; // comma
      if (!object) { visit([...path, item]); continue; }
      const key = tokens[index++];
      index++; // colon
      const property = [...path, JSON.parse(key[0]) as string];
      const value = tokens[index];
      visit(property);
      const last = tokens[index - 1];
      const start = key.index, end = last.index + last[0].length;
      const id = JSON.stringify(property);
      const entries = members.get(id) ?? [];
      entries.push({ start, end, before: source.slice(start, end), after: source.slice(start, value.index) });
      members.set(id, entries);
    }
    index++; // closing brace or bracket
  }
  visit([]);
  return members;
}

function planConfig(source: string, zone: string, minutes: number, keys: string[], textChanges: TextChange[]) {
  const config = JSON.parse(source);
  const members = configMembers(source);
  const edits: Edit[] = [], lines: string[] = [];
  function scheduleEdit(label: string, path: (string | number)[], before: unknown, after: string) {
    const entries = members.get(JSON.stringify(path));
    if (typeof before !== 'string' || !entries) fail(`配置键缺失：${label}`);
    if (entries.length !== 1) fail(`配置原句有多处匹配：${label}`);
    const entry = entries[0];
    if (source.indexOf(entry.before) !== source.lastIndexOf(entry.before)) fail(`配置原句有多处匹配：${label}`);
    edits.push({ ...entry, after: entry.after + JSON.stringify(after) });
    lines.push(`${label} ${before} → ${after}`);
  }
  for (const key of keys) {
    if (key === 'backup' || key === 'review') {
      const at = config?.[key]?.at;
      if (typeof at !== 'string') fail(`配置键缺失：${key}`);
      scheduleEdit(key, [key, 'at'], at, clock(at, minutes).time);
      continue;
    }
    if (!key.startsWith('schedule:') || !Array.isArray(config?.schedules)) fail(`配置键缺失：${key}`);
    const id = key.slice('schedule:'.length);
    const matches = config.schedules.flatMap((item: { id?: string } | null, index: number) => item?.id === id ? [index] : []);
    if (matches.length !== 1) fail(`配置键无法唯一定位：${key}`);
    const at = config.schedules[matches[0]].at;
    if (typeof at !== 'string') fail(`配置键缺失：${key}`);
    scheduleEdit(key, ['schedules', matches[0], 'at'], at, clock(at, minutes).time);
  }
  scheduleEdit('timezone', ['timezone'], config?.timezone, zone);
  for (const { before, after } of textChanges) {
    if (!before) fail('--config-text 不能为空');
    const start = source.indexOf(before);
    if (start === -1) fail('说明文字未找到');
    if (start !== source.lastIndexOf(before)) fail('说明文字有多处匹配');
    const end = start + before.length;
    if (edits.some(edit => start < edit.end && end > edit.start)) fail('说明文字与其他配置改动重叠');
    edits.push({ start, end, before, after });
    lines.push(`说明文字：${before} → ${after}`);
  }
  let next = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    next = next.slice(0, edit.start) + edit.after + next.slice(edit.end);
  }
  if (textChanges.length) JSON.parse(next);
  return { next, lines };
}

function replaceConfig(home: string, content: string) {
  const path = join(home, 'config.json');
  const staging = mkdtempSync(join(home, '.retime-'));
  try {
    const file = join(staging, 'config.json');
    writeFileSync(file, content, { mode: statSync(path).mode & 0o777 });
    renameSync(file, path);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function update(home: string, rules: RuleChange[], source: string, next: string, rollback = false) {
  const uri = pathToFileURL(join(home, 'heya.db')).href;
  const db = new DatabaseSync(uri + '?mode=rw');
  let replaced = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    const statement = db.prepare(`UPDATE agent_schedules SET rule=? WHERE id=? AND rule=?
      ${rollback ? '' : 'AND cancelledAt IS NULL AND doneAt IS NULL AND missedAt IS NULL'}`);
    for (const { id, before, after } of rules) {
      if (rollback && db.prepare('SELECT rule FROM agent_schedules WHERE id=?').get(id)?.rule === before) continue;
      const result = rollback ? statement.run(before, id, after) : statement.run(after, id, before);
      if (result.changes !== 1) fail(`#${id} 自规划以来已变化或不存在`);
    }
    if (readFileSync(join(home, 'config.json'), 'utf8') !== source) fail('config.json 自规划以来已变化');
    replaceConfig(home, next);
    replaced = true;
    readConfig(home);
    db.exec('COMMIT');
  } catch (error) {
    try { if (replaced) replaceConfig(home, source); }
    finally { if (db.isTransaction) db.exec('ROLLBACK'); }
    throw error;
  } finally {
    db.close();
  }
}

function saveBackups(db: DatabaseSync, home: string, rules: RuleChange[], source: string) {
  const stamp = new Date().toISOString().replaceAll(':', '-');
  const history = join(home, 'config-history'), backup = join(home, 'backup');
  mkdirSync(history, { recursive: true, mode: 0o700 });
  mkdirSync(backup, { recursive: true, mode: 0o700 });
  const configBackup = join(history, `config.json.bak-${stamp}-1466`);
  copyFileSync(join(home, 'config.json'), configBackup, constants.COPYFILE_EXCL);
  if (readFileSync(configBackup, 'utf8') !== source) fail('config.json 自规划以来已变化');
  db.prepare('VACUUM INTO ?').run(join(backup, `heya.db.bak-${stamp}-1466`));
  const manifest = join(history, `retime-${stamp}-1466.json`);
  writeFileSync(manifest, JSON.stringify({ home, configBackup, rules } satisfies Manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(`回滚清单 ${manifest}`);
}

function main() {
  const args = process.argv.slice(2);
  const shift = args.indexOf('--shift');
  if (shift >= 0 && /^-\d/.test(args[shift + 1] ?? '')) args.splice(shift, 2, `--shift=${args[shift + 1]}`);
  const { values } = parseArgs({ options: {
    home: { type: 'string' }, to: { type: 'string' }, shift: { type: 'string' },
    ids: { type: 'string' }, 'config-keys': { type: 'string' }, apply: { type: 'boolean' }, rollback: { type: 'string' },
    'config-text': { type: 'string', multiple: true }, 'config-text-to': { type: 'string', multiple: true },
  }, args });
  const home = resolve(values.home || fail('需要 --home'));
  const source = readFileSync(join(home, 'config.json'), 'utf8');
  if (values.rollback !== undefined) {
    if (Object.keys(values).some(key => key !== 'home' && key !== 'rollback')) fail('回滚只接受 --home 和 --rollback');
    const manifest: Manifest = JSON.parse(readFileSync(values.rollback, 'utf8'));
    if (manifest.home !== home || typeof manifest.configBackup !== 'string' || !Array.isArray(manifest.rules)
      || manifest.rules.some(rule => !Number.isSafeInteger(rule?.id) || rule.id <= 0 || typeof rule.before !== 'string' || typeof rule.after !== 'string')
      || new Set(manifest.rules.map(rule => rule.id)).size !== manifest.rules.length) fail('回滚清单无效或主目录不匹配');
    update(home, manifest.rules, source, readFileSync(manifest.configBackup, 'utf8'), true);
  } else {
    const zone = values.to || fail('需要 --to');
    if (/^[+-]/.test(zone)) fail('需要 IANA 时区名称');
    new Intl.DateTimeFormat('en', { timeZone: zone });
    const minutes = Number(values.shift) * 60;
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(values.shift ?? '') || !Number.isSafeInteger(minutes)) fail('--shift 须为可换算成整分钟的小时数');
    if (values.ids === undefined || values['config-keys'] === undefined) fail('需要 --ids 和 --config-keys');
    const ids = list(values.ids);
    const before = values['config-text'] ?? [], after = values['config-text-to'] ?? [];
    if (before.length !== after.length) fail('--config-text 和 --config-text-to 须成对出现');
    const textChanges = before.map((value, index) => ({ before: value, after: after[index] }));
    const config = planConfig(source, zone, minutes, list(values['config-keys']), textChanges);
    const rules: RuleChange[] = [], lines: string[] = [];
    const path = join(home, 'heya.db');
    if (!existsSync(path)) fail('heya.db 不存在');
    // Match daemon status: use WAL when present and avoid sidecars for an idle database.
    const db = new DatabaseSync(existsSync(path + '-wal') ? path : pathToFileURL(path).href + '?immutable=1', { readOnly: true });
    try {
      const select = db.prepare('SELECT title, rule, cancelledAt, doneAt, missedAt FROM agent_schedules WHERE id=?');
      for (const item of ids) {
        const id = Number(item);
        if (!/^[1-9]\d*$/.test(item) || !Number.isSafeInteger(id)) fail('定时 ID 无效');
        const row = select.get(id);
        if (!row) fail(`#${id} 不存在`);
        if (row.cancelledAt !== null || row.doneAt !== null || row.missedAt !== null) fail(`#${id} 已取消、已完成或错过`);
        const before = String(row.rule);
        let after: string;
        try { after = shiftRule(before, minutes); }
        catch (error) { fail(`#${id} ${error instanceof SyntaxError ? '规则 JSON 无效' : (error as Error).message}`); }
        rules.push({ id, before, after });
        lines.push(`#${id} ${row.title} ${before} → ${after}`);
      }
      console.log([...lines, ...config.lines].join('\n'));
      if (values.apply) {
        // Use a normal connection for the SQLite snapshot even if the plan used immutable mode.
        const snapshot = new DatabaseSync(path, { readOnly: true });
        try { saveBackups(snapshot, home, rules, source); }
        finally { snapshot.close(); }
      }
    } finally {
      db.close();
    }
    if (values.apply) update(home, rules, source, config.next);
  }
  console.log('需要重启 daemon 才生效');
}

try { main(); }
catch (error) {
  console.error(error instanceof SyntaxError ? 'JSON 格式无效' : (error as Error).message);
  process.exitCode = 1;
}
