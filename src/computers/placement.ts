import { compatibility } from './compatibility.ts';
import type { Cell } from '../models/types.ts';
// Which computer takes a task, and whether a task should move at the end of a turn
// (docs/design/computers.md「怎么平衡」, 「所有任务都支持搬到其他电脑。动态调控」).
// Pure: the readings come in, a choice and every computer's pressure go out.
// Nothing pins a task to the computer it started on any more; what that computer alone
// has (iPhone, logged-in Chrome …) is borrowed step by step, and placement charges the
// travel. Any doubt stays here.
import type { Capability, ComputerId, Material, Placement, PressureRow, Reading, Resources, TaskNeeds } from './types.ts';
import { ownerPattern } from '../agent/personal.ts';
export const STALE_MS = 45_000;
// The idlest computer takes a new task. MARGIN is only readings' noise: a score difference smaller
// than this moves nothing, so neither side wins on a sampling wobble.
export const MARGIN = 0.05;
// Each task running on a computer presses it a little: counted on both sides alike, this one included, so an origin
// with many tasks but a low CPU sample hands the next one over (was added to the other computer only).
const PER_TASK = 0.1;
// Someone at the keyboard, or running on battery: that computer gives less.
const IN_USE_BUDGET = 0.6;
const BATTERY_BUDGET = 0.5;
// A computer is memory-tight when almost nothing is truly free or it is swapping out at this rate (vm_stat pages/s).
const MEM_TIGHT_MIB = 1024;
const SWAP_TIGHT_PER_S = 200;
// Travel: each capability borrowed costs a little per step; files by size.
const BORROW_COST = 0.08;
const FILES_COST_PER_GIB = 0.5;

// What one ordinary task takes (measured: about 0.4 GiB of memory and a little CPU); heavy work several cores.
const LIGHT: Resources = { cpu: 0.5, memMiB: 410 };
const HEAVY: Resources = { cpu: 2.5, memMiB: 2048 };
// Work whose tools take several cores: browsers, builds, test suites, simulators, media.
const HEAVY_WORDS = /截图|浏览器|无头|playwright|puppeteer|screen-qa|构建|编译|打包|build|xcodebuild|测试|\btests?\b|模拟器|simulator|视频|ffmpeg|渲染|训练|回测|backtest|benchmark|压测/i;

// What the words ask of the computer the task started on (the old staysLocal list, now a
// list of things to borrow).
const NEEDS = (): readonly [Capability, RegExp][] => [
  ['iphone', /iphone|ipad|手机|phone_|testflight/i],
  ['chrome', /chrome-use|chrome|浏览器登录|登录态|已登录|登录后|cookie|我的账号|小红书|微博|推特|twitter|x\.com|知乎|微信|飞书|discord|slack|gmail|我的邮件|邮箱|淘宝|京东|闲鱼|抖音|b站|bilibili/i],
  ['files', new RegExp(String.raw`${ownerPattern()}发来的文件|本地文件|本地的|桌面|desktop|downloads|documents|下载目录|文稿|icloud|照片|相册|录屏|/private/|/tmp/`, 'i')],
  ['clipboard', /剪贴板|粘贴板|clipboard|cliplog|刚复制/i],
  ['secrets', /密码库|我的密码|bitwarden|1password|1pass|钥匙串|keychain/i],
  ['files', /profile-use|个人资料|证件|护照|身份证|通行证|入境卡|银行卡|住址/i],
  ['sms', /短信|imessage|message-use|验证码|\bsms\b/i],
  ['apps', /提醒事项|日历|备忘录|launchd/i],
  ['deploy', /部署|上线|重启|daemon restart/i],
];
// Work that is the starting computer's own (: 「清理 example-mac-a 磁盘空间」 went to the other one twice): it
// names this computer, or works on its disk. Not guessed from what the work is (:「部署、重启、换版」 are as
// often a site's or a service's anywhere); what only one computer has goes by OWNED below.
const STAYS = (name: string | undefined): readonly [string, RegExp][] => [
  ['点名这台电脑', new RegExp(`这台|本机${name ? `|${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` : ''}`, 'i')],
  ['这台的磁盘', /磁盘|硬盘|disk\s*space|清理空间|存储空间/i],
];
// What the work needs that only some computers have, each reporting it (status `owns`): Heya's release signing
// key (apps/desktop/scripts/build-dist.sh) for a release.
const OWNED: readonly [Capability, RegExp][] = [
  ['release-key', /签名|公证|notari[sz]|codesign|发版|发布.{0,8}(新版|版本|安装包|朋友版)/i],
];
const OWNED_WORDS: Record<string, string> = { 'release-key': 'Heya 发版签名私钥' };
// A repo named by path under ~/code: worked on in that computer's own clone.
const REPO = /(?:~|\/Users\/[^/\s]+)\/code\/([\w.-]+(?:\/[\w.-]+)?)/;

export type NeedsInput = { title?: unknown; prompt?: unknown; cwd?: unknown; attachments?: Material[]; agents: string[]; home: ComputerId; homeName?: string };

export function needsOf(input: NeedsInput): TaskNeeds {
  const text = [input.title, input.prompt].filter(value => typeof value === 'string').join('\n');
  const borrows = [...new Set(NEEDS().filter(([, pattern]) => pattern.test(text)).map(([capability]) => capability))];
  const cwd = typeof input.cwd === 'string' ? input.cwd : undefined;
  const repo = REPO.exec(cwd ?? '')?.[1] ?? REPO.exec(text)?.[1];
  // A directory that is not one of the owner's repos is that computer's files.
  if (cwd && !REPO.test(cwd) && !borrows.includes('files')) borrows.push('files');
  const stays = STAYS(input.homeName).find(([, pattern]) => pattern.test(text))?.[0];
  const needs = OWNED.filter(([, pattern]) => pattern.test(text)).map(([capability]) => capability);
  return { agents: input.agents, expect: HEAVY_WORDS.test(text) ? HEAVY : LIGHT, borrows, files: input.attachments ?? [], home: input.home,
    ...(repo ? { repo: repo.replace(/\.git$/, '') } : {}), ...(stays ? { stays } : {}), ...(needs.length ? { needs } : {}) };
}

const fresh = (reading: Reading | undefined, now: number): reading is Reading =>
  !!reading && now - reading.receivedAt >= 0 && now - reading.receivedAt <= STALE_MS;

// The share of this computer the task would leave in use, or undefined when it cannot
// take it (no slot, agent missing, protocol unknown, memory critical, readings missing).
export function pressure(needs: TaskNeeds, reading: Reading, isHome: boolean): number | undefined {
  const judged = judge(needs, reading, isHome);
  return typeof judged === 'number' ? judged : undefined;
}

// Each resource as a share of that computer's own size after taking the task, and the tightest one as the score.
// Older heyas send no loadPerCore/memIdleMiB: their readings are scored by the earlier formula, so nothing breaks.
export type Pressure = { value: number; parts: { cpu: number; mem: number; gpu?: number } };
export function score(needs: TaskNeeds, reading: Reading, isHome: boolean, protocol = compatibility): Pressure | string {
  const s = reading.status;
  const cpuKnown = s.loadPerCore != null || s.cpuIdle !== null;
  const memKnown = s.memIdleMiB != null || s.memFreeMiB !== null;
  if (!cpuKnown || !memKnown || !(s.cores > 0)) return '负载读数不全';
  if (!isHome) {
    if (protocol(s) !== 'compatible') return '后台协议版本不兼容';
    if (needs.stays) return `要在发起的电脑上做（${needs.stays}）`;
    const lacking = (needs.needs ?? []).filter(capability => !s.owns.includes(capability));
    if (lacking.length) return `没有${lacking.map(capability => OWNED_WORDS[capability] ?? capability).join('、')}`;
    if (s.running >= s.capacity) return `名额满（${s.running}/${s.capacity}）`;
    const missing = needs.agents.filter(kind => !s.agents.some(agent => agent.kind === kind && agent.ready === true));
    if (missing.length) return `没有准备好的 ${missing.join('、')}`;
    if (needs.repo && !s.repos.some(repo => repo.name === needs.repo)) return `没有仓库 ${needs.repo}`;
  }
  if (s.memPressure !== null && s.memPressure >= 4) return '内存紧张';
  // Truly free memory nearly gone, or swapping out hard: it cannot take another task without pressure.
  if (s.memIdleMiB != null && s.memIdleMiB < MEM_TIGHT_MIB) return '内存紧张';
  if (s.swapoutPerS != null && s.swapoutPerS >= SWAP_TIGHT_PER_S) return '内存紧张';
  const budget = (s.userActive ? IN_USE_BUDGET : 1) * (s.onBattery ? BATTERY_BUDGET : 1);
  const running = (s.runningTasks ?? s.running) * PER_TASK;
  if (s.loadPerCore != null && s.memIdleMiB != null) {
    // CPU: what all processes already use (1-minute average) plus this task, over what the computer gives.
    const cpu = (s.loadPerCore * s.cores + s.reserved.cpu + needs.expect.cpu) / (s.cores * budget);
    // Memory: what is occupied (total minus truly idle), plus this task, over what the computer gives.
    const mem = (Math.max(0, s.memTotalMiB - s.memIdleMiB) + s.reserved.memMiB + needs.expect.memMiB) / Math.max(1, s.memTotalMiB * budget);
    const gpu = s.gpuUtil == null ? undefined : s.gpuUtil / 100;
    const parts = { cpu, mem, ...(gpu === undefined ? {} : { gpu }) };
    return { value: Math.max(cpu, mem, gpu ?? 0) + running, parts };
  }
  // Older heyas: the earlier formula, without the one-sided PER_TASK.
  if (s.cpuIdle === null || s.memFreeMiB === null) return '负载读数不全';
  const cpu = (s.cores * (1 - s.cpuIdle) + s.reserved.cpu + needs.expect.cpu) / (s.cores * budget);
  const mem = (needs.expect.memMiB + s.reserved.memMiB) / Math.max(1, s.memFreeMiB) + (s.memPressure !== null && s.memPressure >= 2 ? 0.5 : 0);
  return { value: Math.max(cpu, mem) + running, parts: { cpu, mem } };
}

// The score, or why this computer cannot take the task (logged with each placement:).
export function judge(needs: TaskNeeds, reading: Reading, isHome: boolean): number | string {
  const judged = score(needs, reading, isHome);
  return typeof judged === 'string' ? judged : judged.value;
}

// What moving the task away from where its things are costs.
export function travel(needs: TaskNeeds, to: ComputerId): number {
  if (to === needs.home) return 0;
  const bytes = needs.files.reduce((sum, file) => sum + file.bytes, 0);
  return needs.borrows.length * BORROW_COST + bytes / 2 ** 30 * FILES_COST_PER_GIB;
}

export function placeTask(needs: TaskNeeds, self: Reading | undefined, others: readonly Reading[], now: number, withParent?: ComputerId, cells?: readonly Cell[], protocol = compatibility): Placement {
  if (cells) {
    const needsExact = { ...needs, agents: [] };
    const rows = [self ? { ...self, status: { ...self.status, computer: 'local' } } : undefined, ...others]
      .filter((r): r is Reading => !!r && fresh(r, now) && cells.some(c => c.computer === r.status.computer && c.state === 'ready'))
      .flatMap(r => { const value = pressure(needsExact, r, r.status.computer === 'local'); return value === undefined ? [] : [{ computer: r.status.computer, value: value + travel(needsExact, r.status.computer) }]; });
    rows.sort((a, b) => a.value - b.value || (a.computer === 'local' ? -1 : 1));
    const home = rows.find(r => r.computer === 'local'), best = rows[0];
    const chosen = home && best && home.value <= best.value + MARGIN ? home : best;
    return { computer: chosen?.computer ?? '', reason: chosen ? 'exact' : 'no-ready', pressure: rows };
  }
  // What the work needs and this computer has not: only computers that have it are candidates, before
  // any parent, load or reading of this one (codex-sol review). None has it: here, saying so (the task finds out).
  if ((needs.needs ?? []).some(capability => !(self?.status.owns ?? []).includes(capability))) return holder(needs, others, now, protocol);
  if (!fresh(self, now)) return { computer: 'local', reason: 'no-load', pressure: [] };
  const home = score(needs, self, true);
  // No usable reading here is still「任何疑问留本机」; a tight one is not a doubt — the others are compared by the same rule.
  if (typeof home === 'string' && home === '负载读数不全') return { computer: 'local', reason: 'no-load', pressure: [] };
  if (typeof home === 'string') return placeWithoutSelf(needs, others, now, withParent, home, protocol);
  const rows: PressureRow[] = [{ computer: 'local', value: home.value, parts: home.parts }];
  const excluded: { computer: ComputerId; why: string }[] = [];
  for (const reading of others) {
    const id = reading.status.computer;
    if (!fresh(reading, now)) { excluded.push({ computer: id, why: '读数过期' }); continue; }
    const value = score(needs, reading, false, protocol);
    if (typeof value === 'string') excluded.push({ computer: reading.status.computer, why: value });
    else rows.push({ computer: reading.status.computer, value: value.value + travel(needs, reading.status.computer), parts: value.parts });
  }
  const best = rows.slice(1).sort((a, b) => a.value - b.value || a.computer.localeCompare(b.computer))[0];
  const shown = { pressure: rows, ...(excluded.length ? { excluded } : {}) };
  const idlest = [...rows].sort((a, b) => a.value - b.value || (a.computer === 'local' ? -1 : b.computer === 'local' ? 1 : a.computer.localeCompare(b.computer)))[0]!;
  // A task another task started goes where that one runs (same clone, same setting:) unless another is clearly idler.
  const parentRow = withParent ? rows.find(row => row.computer === withParent) : undefined;
  if (parentRow && parentRow.value <= idlest.value + MARGIN) return { computer: parentRow.computer, reason: 'with-parent', ...shown };
  if (!best) return { computer: 'local', reason: needs.stays ? 'stays' : rows.length === 1 && others.length ? 'no-fit' : 'alone', ...shown };
  return best.value + MARGIN < home.value ? { computer: best.computer, reason: 'idler', ...shown } : { computer: 'local', reason: 'local-fits', ...shown };
}

// This computer cannot take the task (memory tight): another one gets it, judged the same way, or it stays here
// because a task must run somewhere (the failing computer is logged with the reason).
function placeWithoutSelf(needs: TaskNeeds, others: readonly Reading[], now: number, withParent: ComputerId | undefined, why: string, protocol: typeof compatibility): Placement {
  const rows: PressureRow[] = [];
  const excluded: { computer: ComputerId; why: string }[] = [{ computer: 'local', why }];
  // A task that must work on this computer's own disk or under its name does not move, tight or not.
  if (needs.stays) return { computer: 'local', reason: 'stays', pressure: rows, excluded };
  for (const reading of others) {
    const id = reading.status.computer;
    if (!fresh(reading, now)) { excluded.push({ computer: id, why: '读数过期' }); continue; }
    const value = score(needs, reading, false, protocol);
    if (typeof value === 'string') excluded.push({ computer: id, why: value });
    else rows.push({ computer: id, value: value.value + travel(needs, id), parts: value.parts });
  }
  const best = [...rows].sort((a, b) => a.value - b.value || a.computer.localeCompare(b.computer))[0];
  const parentRow = withParent ? rows.find(row => row.computer === withParent) : undefined;
  if (!best) return { computer: 'local', reason: 'local-tight', pressure: rows, excluded };
  if (parentRow && parentRow.value <= best.value + MARGIN) return { computer: parentRow.computer, reason: 'with-parent', pressure: rows, excluded };
  return { computer: best.computer, reason: 'local-tight', pressure: rows, excluded };
}

// The owner named the computer (New task's 电脑,): it takes the task or says why not, and no other
// takes it instead. What the owner picked is not second-guessed from the words (no `stays`, no load margin); only
// what that computer cannot do refuses: gone quiet, no slot, no ready agent, no clone of the repo, no key it needs.
export type PinRefusal = 'computer-protocol' | 'computer-offline' | 'computer-full' | 'computer-agent' | 'computer-repo' | 'computer-key' | 'computer-busy';
export function pinRefusal(needs: TaskNeeds, reading: Reading | undefined, now: number, protocol = compatibility): PinRefusal | undefined {
  if (!fresh(reading, now)) return 'computer-offline';
  const s = reading.status;
  if (protocol(s) !== 'compatible') return 'computer-protocol';
  if (s.cpuIdle === null || s.memFreeMiB === null) return 'computer-offline';
  if ((needs.needs ?? []).some(capability => !s.owns.includes(capability))) return 'computer-key';
  if (s.running >= s.capacity) return 'computer-full';
  if (needs.agents.some(kind => !s.agents.some(agent => agent.kind === kind && agent.ready === true))) return 'computer-agent';
  if (needs.repo && !s.repos.some(repo => repo.name === needs.repo)) return 'computer-repo';
  if (s.memPressure !== null && s.memPressure >= 4) return 'computer-busy';
  return undefined;
}
// A directory another computer has too: one of the owner's repos under ~/code (its own clone there).
export const inCodeRepo = (cwd: string): boolean => REPO.test(cwd);

// The least pressed of the computers that have what the task needs, this one not among them.
function holder(needs: TaskNeeds, others: readonly Reading[], now: number, protocol = compatibility): Placement {
  const rows: PressureRow[] = [];
  const excluded: { computer: ComputerId; why: string }[] = [{ computer: 'local', why: `没有${(needs.needs ?? []).map(c => OWNED_WORDS[c] ?? c).join('、')}` }];
  for (const reading of others) {
    const id = reading.status.computer;
    if (!fresh(reading, now)) { excluded.push({ computer: id, why: '读数过期' }); continue; }
    const value = score(needs, reading, false, protocol);
    if (typeof value === 'string') excluded.push({ computer: id, why: value });
    else rows.push({ computer: id, value: value.value + travel(needs, id), parts: value.parts });
  }
  const best = rows.sort((a, b) => a.value - b.value || a.computer.localeCompare(b.computer))[0];
  return best ? { computer: best.computer, reason: 'owns', pressure: rows, excluded } : { computer: 'local', reason: 'nowhere', pressure: rows, excluded };
}
