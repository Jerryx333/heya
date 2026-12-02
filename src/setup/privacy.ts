import { isWindows, localProcesses, macProgram } from '../platform/index.ts';
import { lang, say } from '../l10n/index.ts';
// macOS privacy permissions of heya's long-running processes (learned from Rex's
// server.apple.privacy_status). macOS grants them to the app it holds responsible for a
// process — for task sessions that is herdr-core, for the daemon its node — and an app
// cannot read another's, so each process records its own: the daemon at start, herdr
// on each session start (the SessionStart hook). Reading never makes macOS ask anything.
// Not a heya doctor check: whether to grant them is the owner's call (Heya Settings shows them).
import { type ChildProcess, execFileSync } from 'node:child_process';
import { type Stats, existsSync, mkdirSync, readdirSync, readFileSync, unwatchFile, watch, watchFile } from 'node:fs';
import { join } from 'node:path';
import { hcSocketPath } from '../agent/hc.ts';

export const PERMISSIONS = [
  // [key, what the owner sees, System Settings pane]
  ['fullDiskAccess', '完全磁盘访问', 'Privacy_AllFiles'],
  ['screenRecording', '屏幕录制', 'Privacy_ScreenCapture'],
  ['accessibility', '辅助功能', 'Privacy_Accessibility'],
] as const;
export type Permission = typeof PERMISSIONS[number][0];
export type Status = 'granted' | 'denied' | 'unknown';
export interface PrivacyRecord { responsible: string; checkedAt: number; permissions: Record<Permission, Status> }

export const privacyDir = (heyaHome: string) => join(heyaHome, 'privacy');

// Runs in the process being checked, through the developer tools' python3 and ctypes, so nothing is
// compiled or installed. Full Disk Access: whether the user's TCC.db opens. The other two
// ask the system's preflight calls, which never prompt. Writes <dir>/<app>-<hash>.json atomically.
const PROBE = String.raw`
import ctypes, hashlib, json, os, re, sys, tempfile, time
def path(pid):
    buf = ctypes.create_string_buffer(4096)
    return buf.value.decode() if pid > 0 and ctypes.CDLL('/usr/lib/libproc.dylib').proc_pidpath(pid, buf, 4096) > 0 else None
try:
    f = ctypes.CDLL(None).responsibility_get_pid_responsible_for_pid; f.restype = ctypes.c_int; f.argtypes = [ctypes.c_int]
    responsible = path(f(os.getpid()))
except AttributeError:
    responsible = None
def fda():
    try:
        with open(os.path.expanduser('~/Library/Application Support/com.apple.TCC/TCC.db'), 'rb') as h: h.read(1)
        return 'granted'
    except PermissionError: return 'denied'
    except OSError: return 'unknown'
def preflight(lib, name):
    try:
        fn = getattr(ctypes.CDLL(lib), name); fn.restype = ctypes.c_bool
        return 'granted' if fn() else 'denied'
    except Exception: return 'unknown'
record = {'responsible': responsible or '', 'checkedAt': int(time.time() * 1000), 'permissions': {
  'fullDiskAccess': fda(),
  'screenRecording': preflight('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics', 'CGPreflightScreenCaptureAccess'),
  'accessibility': preflight('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices', 'AXIsProcessTrusted')}}
if responsible:
    # Two programs of one name (two nodes) keep a record each.
    name = (re.sub(r'[^A-Za-z0-9._-]', '_', os.path.basename(responsible)) or 'unknown') + '-' + hashlib.sha256(responsible.encode()).hexdigest()[:8]
    fd, tmp = tempfile.mkstemp(dir=sys.argv[1], prefix='.tmp-')
    with os.fdopen(fd, 'w') as h: json.dump(record, h)
    os.replace(tmp, os.path.join(sys.argv[1], name + '.json'))
print(json.dumps(record))
`;

// The developer tools' python3 itself: /usr/bin/python3 is a shim that offers to install
// them when they are missing, a dialog this must never cause. xcode-select -p only prints.
export function python(select = () => execFileSync(macProgram('/usr/bin/xcode-select'), ['-p'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 })): string | undefined {
  try {
    const path = join(select().trim(), 'usr', 'bin', 'python3');
    return existsSync(path) ? path : undefined;
  } catch { return undefined; }
}

// Where task sessions run: herdr-core's binary, session and socket. A probe run through its
// `exec` is a child of that herdr-core server, so macOS holds herdr-core responsible.
export interface PrivacyVia { hcBin: string; hcSession: string; hcSocket: string }

// The probe's command line, run here or through herdr-core. The daemon's own HC_* (another
// session's socket, say) must not steer exec elsewhere: the socket is the one tasks use.
export function probeCommand(command: string, dir: string, via?: PrivacyVia): { file: string; args: string[]; env?: NodeJS.ProcessEnv } {
  const probe = [command, '-I', '-c', PROBE, dir];
  if (via === undefined) return { file: command, args: probe.slice(1) };
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HC_')));
  return { file: via.hcBin, args: ['exec', ...probe], env: { ...env, HC_SESSION: via.hcSession, HC_SOCKET: via.hcSocket } };
}

let probing: ChildProcess | undefined;

// Records this process's permissions in the background — or, with via, task sessions'
// (: granting Full Disk Access to herdr-core stayed「未授权」until a new task started);
// never fails the caller. Through herdr-core only while its server listens (exec would
// start one) and one probe at a time.
export function recordPrivacy(heyaHome: string, via?: PrivacyVia): void {
  if (isWindows) { console.error('Windows 暂不支持 macOS 隐私权限探测'); return; }
  try {
    const command = python();
    if (command === undefined) return;
    if (via && (!existsSync(via.hcSocket) || probing && probing.exitCode === null && probing.signalCode === null)) return;
    const dir = privacyDir(heyaHome);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { file, args, env } = probeCommand(command, dir, via);
    const child = localProcesses.spawnDetached(file, args, { stdio: 'ignore', ...(env ? { env } : {}) });
    child.on('error', () => {}).unref();
    if (via) probing = child;
  } catch { /* Best effort: a missing record shows as「还没读到」. */ }
}

export function readPrivacy(heyaHome: string): PrivacyRecord[] {
  let names: string[];
  try { names = readdirSync(privacyDir(heyaHome)).filter(name => name.endsWith('.json') && !name.startsWith('.')); }
  catch { return []; }
  const records: PrivacyRecord[] = [];
  for (const name of names.sort()) {
    try {
      const value = JSON.parse(readFileSync(join(privacyDir(heyaHome), name), 'utf8')) as PrivacyRecord;
      if (typeof value.responsible === 'string' && value.responsible && typeof value.checkedAt === 'number' && value.permissions) records.push(value);
    } catch { /* A broken record is skipped; the next probe rewrites it. */ }
  }
  return records;
}

const word = (status: Status | undefined) => status === 'granted' ? say().setupPrivacyGranted : status === 'denied' ? say().setupPrivacyDenied : say().setupPrivacyUnknown;

export function formatPrivacy(records: PrivacyRecord[]): string {
  if (records.length === 0) return say().setupPrivacyNoRecords;
  return records.map(record => [say().setupPrivacyChecked(record.responsible, new Date(record.checkedAt).toLocaleString(lang() === 'en' ? 'en-US' : 'zh-CN', { hour12: false })),
    ...PERMISSIONS.map(([key]) => `  ${record.permissions[key] === 'granted' ? '✓' : '✗'} ${({ fullDiskAccess: say().setupPrivacyDisk, screenRecording: say().setupPrivacyScreen, accessibility: say().setupPrivacyAccessibility })[key]}：${word(record.permissions[key])}`)].join('\n')).join('\n');
}

// The daemon itself, then task sessions through herdr-core.
export function recordPrivacyEverywhere(heyaHome: string, via?: Omit<PrivacyVia, 'hcSocket'>): void {
  recordPrivacy(heyaHome);
  if (via) recordPrivacy(heyaHome, { ...via, hcSocket: hcSocketPath(via.hcSession) });
}

// Heya touches this file when Settings → Permissions opens; the daemon then checks itself
// and task sessions once more. Dot-named, so readers skip it.
export const PRIVACY_REQUEST = '.refresh';

// Watches for that touch and probes again, at most once every few seconds. Returns a stop.
export function watchPrivacyRequests(heyaHome: string, record = () => recordPrivacy(heyaHome), now = Date.now): () => void {
  try {
    const dir = privacyDir(heyaHome);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    let last = 0;
    const refresh = () => {
      const at = now();
      if (at - last < 3000) return;
      last = at;
      record();
    };
    const request = join(dir, PRIVACY_REQUEST);
    const onStat = (current: Stats, previous: Stats) => {
      if (current.nlink !== 0 && current.mtimeMs !== previous.mtimeMs) refresh();
    };
    // Keep polling even if native file notifications fail to start or stop arriving.
    watchFile(request, { interval: 1000, persistent: false }, onStat);
    let watcher: ReturnType<typeof watch> | undefined;
    try {
      watcher = watch(dir, (_event, name) => { if (name === PRIVACY_REQUEST) refresh(); });
      watcher.on('error', () => {});
      watcher.unref();
    } catch { /* polling is already active */ }
    return () => {
      watcher?.close();
      unwatchFile(request, onStat);
    };
  } catch { return () => {}; }
}
