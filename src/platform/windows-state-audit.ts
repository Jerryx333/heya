import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { PrivateFiles } from './types.ts';
import { windowsSystem32 } from './processes.ts';
import { windowsPowerShell } from './windows-powershell.ts';
import { isPrivateWindowsDacl, windowsCurrentSid } from './windows-private.ts';

type Entry = { path: string; directory: boolean };
type Audit = (entries: Entry[]) => Map<number, 'private' | 'repair'>;

// One PowerShell startup per scan. Pass paths via stdin so Unicode and shell
// punctuation remain data, and read back only indices of verified paths.
function checkDacls(entries: Entry[]): ReturnType<Audit> {
  if (!entries.length) return new Map();
  const script = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
$data = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
for ($i = 0; $i -lt $data.entries.Count; $i++) {
  $p = $data.entries[$i].path
  try {
    if ($p -notmatch '^[a-zA-Z]:\\') { continue }
    $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($p))
    if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS') { continue }
    $item = Get-Item -LiteralPath $p -Force
    $blockedAttributes = [IO.FileAttributes]::ReparsePoint -bor [IO.FileAttributes]::Encrypted
    while ($null -ne $item -and -not ($item.Attributes -band $blockedAttributes)) {
      if ($item.PSIsContainer) { $item = $item.Parent } else { $item = $item.Directory }
    }
    if ($null -ne $item) { continue }
    Write-Output "repair $i"
    $sections = [Security.AccessControl.AccessControlSections]::Owner -bor [Security.AccessControl.AccessControlSections]::Access
    $acl = (Get-Item -LiteralPath $p -Force).GetAccessControl($sections)
    $sidType = [Security.Principal.SecurityIdentifier]
    if ($acl.GetOwner($sidType).Value -ne $data.sid) { continue }
    $sddl = $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)
    Write-Output "acl $i $sddl"
  } catch { }
}
`;
  const sid = windowsCurrentSid();
  const output = execFileSync(windowsSystem32('WindowsPowerShell\\v1.0\\powershell.exe', process.env),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { input: JSON.stringify({ entries, sid }), encoding: 'utf8', windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'], timeout: 60_000 });
  const statuses: ReturnType<Audit> = new Map();
  for (const [, index] of output.matchAll(/^repair (\d+)\r?$/gm)) statuses.set(Number(index), 'repair');
  for (const [, index, sddl] of output.matchAll(/^acl (\d+) ([^\r\n]+)\r?$/gm)) {
    const n = Number(index);
    if (entries[n] && isPrivateWindowsDacl(sddl!, sid, entries[n].directory)) statuses.set(n, 'private');
  }
  return statuses;
}

export function windowsStateSddl(sid: string, directory: boolean): string {
  const flags = directory ? 'OICI' : '';
  return `O:${sid}D:P(A;${flags};FA;;;${sid})(A;${flags};FA;;;SY)`;
}

function repairDacl(path: string, directory: boolean): void {
  const sid = windowsCurrentSid();
  windowsPowerShell(String.raw`
$item = Get-Item -LiteralPath $p.path -Force
$owner = [Security.AccessControl.AccessControlSections]::Owner
$sidType = [Security.Principal.SecurityIdentifier]
$sections = [Security.AccessControl.AccessControlSections]::Access
if ($item.GetAccessControl($owner).GetOwner($sidType).Value -ne $p.sid) {
  $sections = $sections -bor $owner
}
if ($item.PSIsContainer) {
  $acl = [Security.AccessControl.DirectorySecurity]::new()
} else {
  $acl = [Security.AccessControl.FileSecurity]::new()
}
$acl.SetSecurityDescriptorSddlForm($p.sddl, $sections)
$item.SetAccessControl($acl)
[Console]::WriteLine('true')
`, { path, sid, sddl: windowsStateSddl(sid, directory) });
}

// Verify or repair one credential path with the same volume and DACL rules as HEYA_HOME.
export function protectWindowsCredentialPath(path: string, directory: boolean) {
  const before = lstatSync(path, { bigint: true });
  if (directory ? !before.isDirectory() : !before.isFile() || before.nlink !== 1n) {
    throw new Error('Windows credential path has the wrong type');
  }
  const entries = [{ path, directory }];
  const status = checkDacls(entries).get(0);
  if (status === 'repair') repairDacl(path, directory);
  if (status === undefined || (status === 'repair' && checkDacls(entries).get(0) !== 'private')) {
    throw new Error('Windows credential path is not private');
  }
  const after = lstatSync(path, { bigint: true });
  if (before.dev !== after.dev || before.ino !== after.ino) {
    throw new Error('Windows credential path changed during verification');
  }
  return after;
}

export function auditWindowsState(home: string, check: Audit = checkDacls, files?: PrivateFiles): string[] {
  const root = resolve(home);
  if (sep === '\\' && !/^[a-z]:\\/i.test(root)) return [root];
  const issues = new Set<string>();
  const entries: Entry[] = [];
  const add = (path: string, directory = false, required = false): boolean => {
    try {
      const stat = lstatSync(path);
      if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) {
        issues.add(path);
        return false;
      }
      entries.push({ path, directory });
      return true;
    } catch (error) {
      if (required || (error as NodeJS.ErrnoException).code !== 'ENOENT') issues.add(path);
      return false;
    }
  };
  const list = (path: string) => {
    try { return readdirSync(path); }
    catch { issues.add(path); return []; }
  };
  if (!add(root, true, true)) return [...issues];
  const accounts = join(root, 'accounts');
  if (add(accounts, true)) for (const name of list(accounts)) {
    const account = join(accounts, name);
    try {
      const stat = lstatSync(account);
      if (!stat.isDirectory()) {
        if (stat.isSymbolicLink()) issues.add(account);
        continue;
      }
      const codex = join(account, 'codex');
      if (add(codex, true)) add(join(codex, 'auth.json'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') issues.add(account);
    }
  }
  const provider = join(root, 'provider-keys');
  if (add(provider, true)) for (const name of list(provider)) if (/^key-.*\.secret$/i.test(name)) add(join(provider, name));
  for (const name of list(root)) if (/^init-api-key-/i.test(name) || /\.db(?:-wal|-shm|-journal)?$/i.test(name) || name.toLowerCase() === 'config.json') add(join(root, name));
  for (const [directory, file] of [['free', 'bridge-key'], ['agent', 'hook-endpoint.json'], ['runtime', 'windows-install.json']] as const) {
    const parent = join(root, directory);
    if (add(parent, true)) {
      add(join(parent, file));
      if (directory === 'runtime') add(join(parent, 'windows-setup.json'));
    }
  }
  const checked = (targets: Entry[]) => {
    try { return check(targets); } catch { return new Map(); }
  };
  const valid = checked(entries);
  const repaired = entries.filter((entry, index) => {
    if (valid.get(index) === 'private') return false;
    if (!valid.has(index)) { issues.add(entry.path); return false; }
    try {
      if (files) files.protect(entry.path, entry.directory ? 0o700 : 0o600);
      else repairDacl(entry.path, entry.directory);
      return true;
    }
    catch { issues.add(entry.path); return false; }
  });
  const verified = checked(repaired);
  repaired.forEach(({ path }, index) => { if (verified.get(index) !== 'private') issues.add(path); });
  return [...issues];
}
