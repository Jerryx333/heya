// WorkBuddy 的模型和倍率：只读 WorkBuddy 应用自己缓存的产品配置，和它的模型下拉同一份数据；
// 不调它的接口、不碰它的登录。国内版（provider workbuddy-cn）在 ~/.workbuddy，国际版（workbuddy）在 ~/.workbuddy-ai。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type WorkBuddyProvider = 'workbuddy-cn' | 'workbuddy';
export type WorkBuddyModel = { id: string; name: string; credits: number | null; badges: string[] };
export type WorkBuddyCatalog = { models: WorkBuddyModel[]; at: number };

const DIRS: Record<WorkBuddyProvider, string> = { 'workbuddy-cn': '.workbuddy', workbuddy: '.workbuddy-ai' };
export const isWorkBuddyProvider = (p: unknown): p is WorkBuddyProvider => p === 'workbuddy-cn' || p === 'workbuddy';
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const ID = /^[\w.@/-]{1,100}$/;
// 标签有中文写法就用中文（国际版只有英文：Pro Only、Free now）。
const badge = (v: unknown) => object(v).labelZh ?? object(v).label;

// 「x0.69」「x1.33 credits」「0.50x」「0x」→ 数字；别的写法不猜。
export function parseCredits(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = /^\s*x?\s*(\d+(?:\.\d+)?)\s*x?(?:\s*credits)?\s*$/i.exec(v);
  return m ? Number(m[1]) : null;
}

// 某时区的此刻：分钟数（0–1439）。
function minutesIn(now: number, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now));
    const get = (t: string) => Number(parts.find(p => p.type === t)?.value);
    return get('hour') * 60 + get('minute');
  } catch { return null; }
}
const hhmm = (v: unknown): number | null => {
  const m = typeof v === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(v) : null;
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null;
};

// 活动此刻生效没有：validFrom/validUntil 是时刻，daily 是该时区每天的时段（可跨午夜，start 含、end 不含）。
export function promotionActive(schedule: unknown, now: number): boolean {
  const s = object(schedule);
  const from = typeof s.validFrom === 'string' ? Date.parse(s.validFrom) : NaN, until = typeof s.validUntil === 'string' ? Date.parse(s.validUntil) : NaN;
  if (s.validFrom !== undefined && (Number.isNaN(from) || now < from)) return false;
  if (s.validUntil !== undefined && (Number.isNaN(until) || now >= until)) return false;
  if (s.daily === undefined) return true;
  const minute = minutesIn(now, typeof s.timezone === 'string' ? s.timezone : 'Asia/Shanghai');
  if (minute === null) return false;
  return list(s.daily).some(raw => {
    const start = hhmm(object(raw).start), end = hhmm(object(raw).end);
    if (start === null || end === null) return false;
    // 「0:00–23:59」写的是全天。
    if (start === 0 && end === 23 * 60 + 59) return true;
    return start <= end ? minute >= start && minute < end : minute >= start || minute < end;
  });
}

// 一份产品配置 → 下拉里的模型（agents 里 cli 那项的顺序）；不是这种格式就返回 undefined。
export function parseWorkBuddyConfig(payload: unknown, now: number): WorkBuddyModel[] | undefined {
  const d = object(payload);
  const cli = list(d.agents).map(object).find(a => a.name === 'cli');
  const ids = list(cli?.models).filter((id): id is string => typeof id === 'string' && ID.test(id));
  if (!ids.length) return undefined;
  const defs = new Map(list(d.models).map(object).filter(m => typeof m.id === 'string').map(m => [m.id as string, m]));
  const tiers = list(d.modelTiers).map(object).filter(t => t.enabled === true);
  const promos = list(d.modelPromotions).map(object).filter(p => p.enabled === true && promotionActive(p.schedule, now))
    .sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0));
  const seen = new Set<string>();
  const unique = ids.filter(id => !seen.has(id) && seen.add(id));
  const nameOf = (id: string) => { const n = defs.get(id)?.name; return typeof n === 'string' && n.trim() ? n.trim().slice(0, 80) : id; };
  // 同名的（Hy4 flash 有免费和 0.03 倍两个）名字后面带上编号，选中后去掉倍率也分得清。
  const shared = (id: string) => unique.some(other => other !== id && nameOf(other) === nameOf(id));
  return unique.map(id => {
    const def = defs.get(id) ?? {};
    let credits = parseCredits(def.credits);
    const badges: string[] = [];
    const add = (label: unknown) => {
      const text = typeof label === 'string' ? label.trim().slice(0, 20) : '';
      if (text && !badges.includes(text)) badges.push(text);
    };
    for (const t of tiers) if (list(t.modelIds).includes(id)) add(badge(t.badge));
    let discounted = false;
    for (const p of promos) {
      if (!list(p.modelIds).includes(id)) continue;
      add(badge(p.badge));
      const discount = object(p.discount);
      if (discounted || !Object.keys(discount).length) continue;
      const fixed = parseCredits(discount.discountedCredits), factor = typeof discount.factor === 'number' && discount.factor >= 0 ? discount.factor : null;
      const next = fixed ?? (factor !== null && credits !== null ? Math.round(credits * factor * 100) / 100 : null);
      if (next !== null) { credits = next; discounted = true; }
    }
    const name = shared(id) ? `${nameOf(id)}（${id}）` : nameOf(id);
    return { id, name, credits, badges };
  });
}

// 每份文件（路径 + 修改时间）读过就记住：能用的记原文，坏的或没清单的记 null，下次直接跳过；目录里没了的就忘掉。
let memo = new Map<string, unknown>();
// 应用缓存里修改时间最新、且有下拉清单的那份；没有就 undefined（应用没装、没登录过或格式变了）。
export function workBuddyCatalog(provider: WorkBuddyProvider, options: { home?: string; now?: number } = {}): WorkBuddyCatalog | undefined {
  const cache = join(options.home ?? homedir(), DIRS[provider], 'cache'), now = options.now ?? Date.now();
  const files: { path: string; at: number }[] = [];
  for (const dir of [cache, join(cache, 'conversation-product-spill')]) {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!/^acc-product-config-v3.*\.json$/.test(name)) continue;
      try { const st = statSync(join(dir, name)); if (st.isFile()) files.push({ path: join(dir, name), at: st.mtimeMs }); } catch { /* 刚被应用换掉。 */ }
    }
  }
  files.sort((a, b) => b.at - a.at);
  const keys = new Set(files.map(f => `${f.path}:${f.at}`));
  for (const key of memo.keys()) if (key.startsWith(`${cache}/`) && !keys.has(key)) memo.delete(key);
  for (const file of files) {
    const key = `${file.path}:${file.at}`;
    if (!memo.has(key)) {
      let raw: unknown = null;
      try { raw = JSON.parse(readFileSync(file.path, 'utf8')); } catch { /* 坏的或正被写，记 null。 */ }
      memo.set(key, raw !== null && parseWorkBuddyConfig(raw, now) ? raw : null);
    }
    const raw = memo.get(key);
    const models = raw === null ? undefined : parseWorkBuddyConfig(raw, now);
    if (models) {
      // 只留正在用的这份原文；别的能用的旧文件忘掉，真要用时再读。
      for (const [k, v] of memo) if (k !== key && v !== null && k.startsWith(`${cache}/`)) memo.delete(k);
      return { models, at: file.at };
    }
  }
  return undefined;
}
export const resetWorkBuddyMemo = () => { memo = new Map(); };

const pad = (n: number) => String(n).padStart(2, '0');
// 「GLM-5.3 · 0.69 倍 · 订阅优先」；数据超过一天的加「· 截至 11-20 14:27」，提醒倍率可能已变。
export function workBuddyLabel(m: WorkBuddyModel, at: number, now = Date.now()): string {
  const parts = [m.name, m.credits === null ? '倍率待同步' : `${m.credits} 倍`, ...m.badges];
  if (now - at > 86_400_000) {
    const d = new Date(at);
    parts.push(`截至 ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`);
  }
  return parts.join(' · ');
}
