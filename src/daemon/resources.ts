import { execFile } from 'node:child_process';
import { basename, resolve } from 'node:path';
import { isDarwin } from '../platform/host.ts';
import { redact } from '../security/redact.ts';
import { enqueueResourceAlert, resolveResourceAlerts } from '../store/local-alerts.ts';
import type { Store } from '../store/index.ts';

const GiB = 1024 ** 3;
type Run = (file: string, args: string[], signal?: AbortSignal) => Promise<string>;
export function runResourceCommand(file: string, args: string[], signal?: AbortSignal, timeout = 5000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { signal, timeout, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 ** 2, env: { ...process.env, LC_ALL: 'C' } },
      (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

const halfStates = ['FIN_WAIT_2', 'CLOSE_WAIT'] as const;
function tcpUsage(output: string, range?: { first: number; last: number }) {
  if (!/^Proto\s+Recv-Q\s+Send-Q/m.test(output)) return undefined;
  const ports = new Set<number>();
  const halves = Object.fromEntries(halfStates.map(state => [state, { count: 0, ports: new Set<number>() }]));
  let connections = 0, timeWait = 0;
  for (const line of output.split('\n')) {
    const row = /^tcp\S*\s+\d+\s+\d+\s+(\S+)\s+(\S+)\s+([A-Z][A-Z_0-9]*)\b/.exec(line);
    if (!row || row[3] === 'LISTEN') continue;
    connections++;
    if (row[3] === 'TIME_WAIT') timeWait++;
    const half = halves[row[3]!];
    if (half) half.count++;
    const port = Number(/\.(\d+)$/.exec(row[1]!)?.[1]);
    if (range && port >= range.first && port <= range.last) {
      ports.add(port);
      half?.ports.add(port);
    }
  }
  const portUsage = (count: number) => range ? { ports: count, percent: 100 * count / (range.last - range.first + 1) } : {};
  return { connections, timeWait, range, ...portUsage(ports.size),
    halfClosed: Object.fromEntries(halfStates.map(state => [state, { count: halves[state]!.count, ...portUsage(halves[state]!.ports.size) }])) };
}

const processName = (value: string) => value.replace(/[\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069]/g, '').slice(0, 64) || '未知进程';

function lsofUsage(output: string) {
  const processes = new Map<number, { pid: number; command: string; connections: number; descriptors: Set<number> }>();
  let pid = 0, fd: number | undefined;
  for (const line of output.split('\n')) {
    const value = line.slice(1);
    switch (line[0]) {
      case 'p':
        pid = Number(value);
        if (!processes.has(pid)) processes.set(pid, { pid, command: '未知进程', connections: 0, descriptors: new Set() });
        fd = undefined;
        break;
      case 'c':
        processes.get(pid)!.command = processName(value);
        break;
      case 'f':
        fd = /^\d+$/.test(value) ? Number(value) : undefined;
        if (fd !== undefined) processes.get(pid)!.descriptors.add(fd);
        break;
      case 'T':
        // -Ts asks for TCP state only. lsof has already selected TCP or this PID.
        if (fd !== undefined && value.startsWith('ST=') && value !== 'ST=LISTEN') {
          processes.get(pid)!.connections++;
          fd = undefined;
        }
        break;
    }
  }
  return [...processes.values()].map(({ pid, command, connections, descriptors }) =>
    ({ pid, command, connections, files: descriptors.size }));
}

function memoryLeader(output: string) {
  let top: { pid: number; rssKiB: number; command: string } | undefined;
  for (const line of output.split('\n')) {
    const row = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (row && Number(row[2]) > (top?.rssKiB ?? 0)) {
      top = { pid: Number(row[1]), rssKiB: Number(row[2]), command: processName(basename(row[3]!)) };
    }
  }
  return top;
}

function diskUsage(output: string) {
  const row = output.trim().split('\n').at(-1)?.match(/^(\S+)\s+([1-9]\d*)\s+\d+\s+(-?\d+)\s+\d+%\s+(.*)$/);
  if (!row) return undefined;
  const availableKiB = Math.max(0, Number(row[3]));
  return { device: row[1]!, mount: row[4]!, freeBytes: availableKiB * 1024, freePercent: 100 * availableKiB / Number(row[2]) };
}

function usage(used: number | undefined, limit: number | undefined) {
  if (used === undefined) return undefined;
  return { used, limit, percent: limit ? 100 * used / limit : undefined };
}

export async function collectResources(home: string, options: { run?: Run; platform?: NodeJS.Platform; signal?: AbortSignal; limits?: ReturnType<typeof resourceThresholds> } = {}) {
  if (!(options.platform === undefined ? isDarwin : options.platform === 'darwin')) return undefined;
  const unavailable: string[] = [];
  const sample = async <T>(name: string, file: string, args: string[], parse: (raw: string) => T | undefined) => {
    try {
      const result = parse(await (options.run ?? runResourceCommand)(file, args, options.signal));
      if (result !== undefined) return result;
    } catch { /* A failed probe leaves the other measurements available. */ }
    unavailable.push(name);
    return undefined;
  };
  const sysctl = <T>(name: string, keys: string[], parse: (values: number[]) => T | undefined) =>
    sample(name, '/usr/sbin/sysctl', ['-n', ...keys], raw => {
      const values = raw.trim().split(/\s+/);
      if (values.length === keys.length && values.every(value => /^\d+$/.test(value))) return parse(values.map(Number));
    });
  const limits = options.limits ?? resourceThresholds();
  const disk = (name: string, volume: string) => sample(name, '/bin/df', ['-kP', volume], diskUsage);
  const [range, tcp, lsof, fileLimits, softLimit, homeDisk, rootDisk, memoryFreePercent, memoryPressureLevel] = await Promise.all([
    sysctl('tcpRange', ['net.inet.ip.portrange.first', 'net.inet.ip.portrange.last'], ([first = 0, last = 0]) =>
      first > 0 && last >= first && last <= 65535 ? { first, last } : undefined),
    sample('tcp', '/usr/sbin/netstat', ['-anp', 'tcp'], raw => /^Proto\s+Recv-Q\s+Send-Q/m.test(raw) ? raw : undefined),
    sample('lsof', '/usr/sbin/lsof', ['-nP', '-iTCP', '-p', String(process.pid), '-FpcfT', '-Ts'], raw =>
      /^p\d+$/m.test(raw) ? lsofUsage(raw) : undefined),
    sysctl('systemFiles', ['kern.num_files', 'kern.maxfiles', 'kern.maxfilesperproc'], ([used = 0, limit = 0, perProcess = 0]) =>
      limit > 0 && perProcess > 0 ? { systemFiles: usage(used, limit), perProcess } : undefined),
    sample('processFileLimit', '/bin/sh', ['-c', 'ulimit -n'], raw =>
      raw.trim() === 'unlimited' ? Infinity : /^[1-9]\d*$/.test(raw.trim()) ? Number(raw.trim()) : undefined),
    disk('homeDisk', resolve(home)),
    disk('rootDisk', '/'),
    sample('memory', '/usr/bin/memory_pressure', ['-Q'], raw => {
      const percent = Number(/System-wide memory free percentage:\s*(\d+)%/.exec(raw)?.[1]);
      return percent <= 100 ? percent : undefined;
    }),
    sysctl('memoryPressureLevel', ['kern.memorystatus_vm_pressure_level'], ([level]) =>
      level === 1 || level === 2 || level === 4 ? level : undefined),
  ]);
  const systemFiles = fileLimits?.systemFiles;
  const selfLimit = softLimit !== undefined && fileLimits ? Math.min(softLimit, fileLimits.perProcess) : undefined;
  const selfFiles = lsof?.find(p => p.pid === process.pid)?.files;
  if (lsof && selfFiles === undefined) unavailable.push('processFiles');
  const topTcpProcesses = lsof?.filter(p => p.connections > 0)
    .sort((a, b) => b.connections - a.connections || a.pid - b.pid).slice(0, 3)
    .map(({ pid, command, connections }) => ({ pid, command, connections }));
  const [topFileProcess, topMemoryProcess] = await Promise.all([
    systemFiles?.percent !== undefined && systemFiles.percent > limits.files
      ? sample('topFileProcess', '/usr/sbin/lsof', ['-nP', '-Fpcf'], raw =>
        lsofUsage(raw).sort((a, b) => b.files - a.files || a.pid - b.pid).find(p => p.files > 0))
      : undefined,
    memoryPressureLevel !== undefined && memoryPressureLevel >= 2
      ? sample('topMemoryProcess', '/bin/ps', ['-axo', 'pid=,rss=,comm='], memoryLeader)
      : undefined,
  ]);
  return { tcp: tcp === undefined ? undefined : tcpUsage(tcp, range), topTcpProcesses,
    processFiles: usage(selfFiles, selfLimit), systemFiles, topFileProcess, homeDisk, rootDisk,
    memoryPressureLevel, memoryFreePercent, topMemoryProcess, unavailable: unavailable.sort() };
}

export type ResourceMetrics = NonNullable<Awaited<ReturnType<typeof collectResources>>>;

export function resourceThresholds(env = process.env) {
  const number = (key: string, fallback: number, min = 0, max = 100) => {
    const value = env['HEYA_RESOURCE_' + key];
    const parsed = Number(value);
    return value?.trim() && Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
  };
  const tcpWarn = number('TCP_WARN_PERCENT', 50);
  return { tcpWarn, tcpCritical: Math.max(tcpWarn, number('TCP_CRITICAL_PERCENT', 80)),
    files: number('FILES_PERCENT', 80), diskPercent: number('DISK_PERCENT', 10),
    diskGiB: number('DISK_GIB', 5, 0, Number.MAX_SAFE_INTEGER),
    intervalMs: Math.trunc(number('INTERVAL_MS', 300_000, 1000, 2 ** 31 - 1)) };
}

export function resourceAlerts(metrics: ResourceMetrics, limits = resourceThresholds()) {
  const alerts: { key: string; title: string; body: string; critical: boolean }[] = [];
  const add = (key: string, title: string, detail: string, action: string, critical = true) =>
    alerts.push({ key: 'resources-' + key, title, body: detail + '\n建议：' + action, critical });
  const percent = (value: number) => value.toFixed(1) + '%';
  const tcp = metrics.tcp;
  if (tcp?.range && tcp.percent !== undefined && tcp.percent > limits.tcpWarn) {
    const critical = tcp.percent > limits.tcpCritical;
    const severity = critical ? '严重' : '警告';
    const halves = halfStates.map(state => {
      const item = tcp.halfClosed[state]!;
      return `${state} ${item.count} 条（${percent(item.percent!)}）`;
    }).join('，');
    const processes = metrics.topTcpProcesses?.map(p => `${p.command}（PID ${p.pid}，${p.connections} 条）`).join('、');
    add(critical ? 'tcp-critical' : 'tcp', `临时 TCP 端口占用${severity}`,
      `TCP ${tcp.connections} 条，临时端口 ${tcp.range.first}–${tcp.range.last} 已见 ${tcp.ports} 个（${percent(tcp.percent)}）。${halves}。TIME_WAIT ${tcp.timeWait} 条，无所属进程。lsof 可见进程排名：${processes || '未取得'}。`,
      '检查排名靠前的进程或其容器，降低连接并发并排查未关闭的连接。', critical);
  }
  for (const [key, label, files] of [['system-files', '系统', metrics.systemFiles], ['process-files', 'heya 进程', metrics.processFiles]] as const) {
    if (files?.percent !== undefined && files.percent > limits.files) {
      const top = metrics.topFileProcess;
      const attribution = key === 'process-files' ? `heya PID ${process.pid}。` :
        top ? `lsof 可见句柄最多的是 ${top.command}（PID ${top.pid}，${top.files} 个）。` : '未取得进程排名。';
      add(key, `${label}文件句柄不足`, `${label}已用 ${files.used}/${files.limit}（${percent(files.percent)}）。${attribution}`,
        key === 'system-files' ? '用 lsof 按 PID 检查打开文件最多的进程，排查句柄泄漏。' : '用 lsof 检查 heya 进程打开的文件和套接字，排查句柄泄漏。');
    }
  }
  for (const [key, label, disk] of [['home-disk', 'HEYA_HOME', metrics.homeDisk], ['root-disk', '根卷', metrics.rootDisk]] as const) {
    if (key === 'root-disk' && sameDisk(metrics)) continue;
    if (disk && (disk.freePercent < limits.diskPercent && disk.freeBytes < limits.diskGiB * GiB)) {
      add(key, `${label}磁盘空间不足`, `${label}剩余 ${(disk.freeBytes / GiB).toFixed(1)} GiB（${percent(disk.freePercent)}）。`,
        '检查该卷的大文件、日志和容器镜像，清理或移走确认可处理的数据。');
    }
  }
  if (metrics.memoryPressureLevel && metrics.memoryPressureLevel >= 2) {
    const top = metrics.topMemoryProcess;
    const attribution = top ? `RSS 最大的是 ${top.command}（PID ${top.pid}，${(top.rssKiB / 1024 ** 2).toFixed(1)} GiB）。` : '未取得进程排名。';
    const free = metrics.memoryFreePercent === undefined ? '' : `可用内存指标 ${percent(metrics.memoryFreePercent)}。`;
    add('memory', '系统内存压力高', `内核内存压力${metrics.memoryPressureLevel === 4 ? '严重' : '警告'}。${free}${attribution}`,
      '在活动监视器的内存页检查占用靠前的进程，降低其负载。', metrics.memoryPressureLevel === 4);
  }
  return alerts;
}

function sameDisk({ homeDisk, rootDisk }: ResourceMetrics) {
  return homeDisk && rootDisk && (homeDisk.device === rootDisk.device || homeDisk.freeBytes === rootDisk.freeBytes);
}

export function recordResourceAlerts(store: Store, metrics: ResourceMetrics, limits: ReturnType<typeof resourceThresholds>, now: number) {
  const alerts = resourceAlerts(metrics, limits);
  const active = new Set(alerts.map(alert => alert.key));
  const measured = [
    ['tcp', metrics.tcp?.percent], ['tcp-critical', metrics.tcp?.percent],
    ['system-files', metrics.systemFiles?.percent], ['process-files', metrics.processFiles?.percent],
    ['home-disk', metrics.homeDisk?.freeBytes], ['root-disk', metrics.rootDisk?.freeBytes],
    ['memory', metrics.memoryPressureLevel],
  ] as const;
  return store.transaction(() => {
    const resolved = new Set(measured.filter(([, value]) => value !== undefined).map(([name]) => 'resources-' + name));
    for (const key of active) resolved.delete(key);
    if (resolved.size) resolveResourceAlerts(store, resolved, now);
    return alerts.filter(alert => enqueueResourceAlert(store, alert, now).status === 'queued');
  });
}

export function watchResources(home: string, store: Store, now = Date.now, options: {
  env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; run?: Run;
} = {}): () => void {
  const env = options.env ?? process.env;
  if (!(options.platform === undefined ? isDarwin : options.platform === 'darwin') || env.HEYA_RESOURCE_MONITOR === 'off') return () => {};
  const limits = resourceThresholds(env);
  const controller = new AbortController();
  let collecting = false;
  const poll = async () => {
    if (collecting || controller.signal.aborted) return;
    collecting = true;
    try {
      const metrics = await collectResources(home, { ...options, signal: controller.signal, limits });
      if (!metrics || controller.signal.aborted) return;
      const alerts = recordResourceAlerts(store, metrics, limits, now());
      if (alerts.length) await (options.run ?? runResourceCommand)('/usr/bin/osascript', [
        '-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Heya"', '-e', 'end run',
        redact(alerts.map(alert => alert.title).join('，')),
      ], controller.signal);
    } catch {
      if (!controller.signal.aborted) console.error('daemon: 本机资源检查或通知失败');
    } finally {
      collecting = false;
    }
  };
  let interval: NodeJS.Timeout | undefined;
  const first = setTimeout(() => {
    interval = setInterval(poll, limits.intervalMs).unref();
    void poll();
  }, 30_000).unref();
  return () => { clearTimeout(first); clearInterval(interval); controller.abort(); };
}
