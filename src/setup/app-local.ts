import { isDarwin } from '../platform/os.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { legacyLocalPolicy } from '../channels/app/legacy-local.ts';
import { localSocketPath } from '../channels/app/origin.ts';
import type { AppConfig } from '../config/index.ts';
import { legacySocketSeen, recentLegacyDevices } from '../store/app-local.ts';
import type { Check } from './index.ts';

export function appLocalChecks(home: string, config: AppConfig, now: number): Check[] {
  const path = localSocketPath(home);
  if (!path) return [{ name: 'Heya 本机连接：Windows 沿用 TCP', ok: true }];
  let mode = '不存在', safe = false;
  try {
    const socket = lstatSync(path), dir = lstatSync(dirname(path));
    mode = `${(socket.mode & 0o7777).toString(8)}，目录 ${(dir.mode & 0o7777).toString(8)}`;
    safe = socket.isSocket() && dir.isDirectory() && socket.uid === process.getuid?.() && dir.uid === socket.uid
      && (socket.mode & 0o7777) === 0o600 && (dir.mode & 0o7777) === 0o700;
    if (safe && isDarwin) {
      const listing = execFileSync('/bin/ls', ['-lde', dirname(path), path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      if (/^\s*\d+:/m.test(listing)) { safe = false; mode += '，含 ACL'; }
    }
  } catch { safe = false; }
  // Missing is not a fault by itself (daemon stopped, or not yet updated); present but unsafe is.
  const missing = mode === '不存在';
  const checks: Check[] = [{ name: `Heya 本机专用口：${missing ? '未开（daemon 未运行或未更新）' : mode}`, ok: safe || missing,
    ...(!safe && !missing ? { fix: '检查 daemon 日志中的 app http: local socket unavailable' } : {}) }];
  const policy = legacyLocalPolicy(config.legacyLocalTcp, () => {});
  let db: DatabaseSync | undefined;
  try {
    const file = join(home, 'heya.db');
    if (existsSync(file)) db = new DatabaseSync(file, { readOnly: true });
    const migratedSchema = !!db?.prepare("SELECT 1 FROM sqlite_master WHERE name='app_local_devices'").get();
    const state = migratedSchema ? db : undefined;
    const enabled = safe && policy.enabled(state, now);
    const devices = state ? recentLegacyDevices(state, now) : [];
    checks.push({ name: `Heya 主口过渡期：${enabled ? '开启' : '关闭'}，截止日 ${policy.date}（UTC）`, ok: true },
      { name: `Heya 专用口验签记录：${state && legacySocketSeen(state) ? '有' : '无'}`, ok: true },
      { name: `最近 7 天经主口按本机访问的设备：${devices.length ? devices.map(name => JSON.stringify(name)).join('、') : '无'}`, ok: true });
  } catch {
    checks.push({ name: 'Heya 主口过渡期：读取设备记录失败', ok: false });
  } finally { db?.close(); }
  return checks;
}
