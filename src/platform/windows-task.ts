import { createHash } from 'node:crypto';
import { redact } from '../security/redact.ts';
import { win32 } from 'node:path';
import { windowsPowerShell, windowsQuotedPath } from './windows-powershell.ts';

// Task Scheduler XML uses unsignedByte for RestartOnFailure/Count.
export const TASK_RESTART_COUNT = 255;
export function windowsTaskKey(home: string, sid: string): string {
  const key = win32.normalize(home).replace(/[\\/]+$/, '').toLowerCase();
  return createHash('sha256').update(sid + '\0' + key).digest('hex').slice(0, 32);
}

export const windowsTaskName = (home: string, sid: string) => 'ai.heya.' + windowsTaskKey(home, sid);

type Autostart = 's4u' | 'logon';

export function windowsHostLayout(bootstrap: string, localAppData?: string) {
  if (!localAppData || !win32.isAbsolute(localAppData)) return null;
  const root = win32.join(localAppData, 'Heya');
  const relative = win32.relative(win32.join(root, 'versions'), bootstrap);
  if (!/^[a-z0-9][a-z0-9._-]{0,127}\\engine\\heya\\bin\\heya-bootstrap\.mjs$/i.test(relative)) return null;
  return { root, executable: win32.join(root, 'HeyaHost.exe'), home: win32.join(root, 'heya'),
    node: win32.join(win32.dirname(bootstrap), '..', '..', 'node.exe') };
}

export function windowsTaskDefinition(home: string, sid: string, executable: string, bootstrap: string, localAppData?: string) {
  const host = windowsHostLayout(bootstrap, localAppData);
  if (host && (win32.normalize(home).toLowerCase() !== host.home.toLowerCase() ||
      win32.normalize(executable).toLowerCase() !== host.node.toLowerCase()))
    throw new Error('Heya 每用户安装需要使用固定 HEYA_HOME 和版本目录内的 Node');
  const cwd = host?.root ?? win32.dirname(win32.dirname(bootstrap));
  const image = host?.executable ?? executable;
  const args = host ? 'service ' + createHash('sha256').update(sid).digest('hex').slice(0, 32)
    : windowsQuotedPath(bootstrap) + ' service run ' + Buffer.from(home, 'utf8').toString('base64url');
  if (![home, image, bootstrap].every(path => win32.isAbsolute(path) && !/[\x00-\x1f"]/.test(path)) ||
      ![image, args, cwd].every(field => !/%[^%]+%/.test(field)))
    throw new Error('计划任务需要绝对路径，动作字段不得包含可展开的 %变量%');
  return { name: windowsTaskName(home, sid), sid, executable: image, args, cwd, logon: 'S4U' as 'S4U' | 'Interactive', level: 'Limited',
    triggerCount: 1, boot: true, triggerSid: null as string | null, delay: 60, triggerEnabled: true, unrestrictedTrigger: true,
    actionCount: 1, execAction: true, enabled: true, allowDemand: true, onlyIdle: false, onlyNetwork: false,
    disallowBattery: false, stopOnBattery: false, timeLimit: 0, instances: 'IgnoreNew', restartInterval: 60, restartCount: TASK_RESTART_COUNT };
}

export type TaskDefinition = ReturnType<typeof windowsTaskDefinition>;

export function withWindowsAutostart(definition: TaskDefinition, mode: Autostart): TaskDefinition {
  return mode === 'logon' ? { ...definition, logon: 'Interactive', boot: false, triggerSid: definition.sid, delay: 0 }
    : { ...definition, logon: 'S4U', boot: true, triggerSid: null, delay: 60 };
}

export function windowsTaskAutostart(task: TaskInspection | null): Autostart | null {
  if (task?.definition.logon === 'Interactive') return 'logon';
  if (task?.definition.logon === 'S4U') return 's4u';
  return null;
}

export type TaskInspection = { status: string; lastResult: number; definition: Partial<TaskDefinition> };
export interface TaskScheduler {
  read(name: string): TaskInspection | null;
  register(definition: TaskDefinition, replace?: boolean): void;
  enable(name: string): void;
  start(name: string): void;
  stop(name: string): void;
  remove(name: string): void;
}

export function taskMatches(task: TaskInspection, expected: TaskDefinition): boolean {
  return (Object.keys(expected) as (keyof TaskDefinition)[]).every(key => task.definition[key] === expected[key]);
}

const adminToken = String.raw`
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principalToken = [Security.Principal.WindowsPrincipal]::new($identity)
$administrator = $principalToken.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
`;

const batchPolicyPrelude = adminToken + String.raw`
if (-not $administrator -and -not $p.checkOrdinaryPolicy) {
  [Console]::WriteLine('{"administrator":false,"batchLogon":null}')
  return
}
function HasSid($sids) {
  foreach ($sid in $sids) {
    if ($identity.User.Equals($sid) -or $principalToken.IsInRole($sid)) { return $true }
  }
  return $false
}
function WriteAccess($batchLogon) {
  [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{administrator=$administrator; batchLogon=$batchLogon}))
}
`;

const lsaAccessScript = batchPolicyPrelude + String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Security.Principal;

public static class HeyaLsaRights {
    [StructLayout(LayoutKind.Sequential)]
    private struct ObjectAttributes {
        public int Length;
        public IntPtr RootDirectory, ObjectName;
        public uint Attributes;
        public IntPtr SecurityDescriptor, SecurityQualityOfService;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct UnicodeString {
        public ushort Length, MaximumLength;
        public IntPtr Buffer;
    }

    [DllImport("advapi32.dll")]
    private static extern uint LsaOpenPolicy(IntPtr system, ref ObjectAttributes attributes, uint access, out IntPtr policy);
    [DllImport("advapi32.dll")]
    private static extern uint LsaEnumerateAccountsWithUserRight(IntPtr policy, ref UnicodeString right, out IntPtr buffer, out int count);
    [DllImport("advapi32.dll")]
    private static extern uint LsaFreeMemory(IntPtr buffer);
    [DllImport("advapi32.dll")]
    private static extern uint LsaClose(IntPtr policy);

    public static SecurityIdentifier[][] ReadBatchRights() {
        var attributes = new ObjectAttributes { Length = Marshal.SizeOf(typeof(ObjectAttributes)) };
        // POLICY_LOOKUP_NAMES | POLICY_VIEW_LOCAL_INFORMATION
        IntPtr policy;
        uint status = LsaOpenPolicy(IntPtr.Zero, ref attributes, 0x801, out policy);
        if (status != 0) throw new InvalidOperationException("LsaOpenPolicy: " + status);
        try {
            return new[] { ReadRight(policy, "SeBatchLogonRight"), ReadRight(policy, "SeDenyBatchLogonRight") };
        } finally {
            LsaClose(policy);
        }
    }

    private static SecurityIdentifier[] ReadRight(IntPtr policy, string name) {
        var right = new UnicodeString {
            Length = (ushort)(name.Length * 2),
            MaximumLength = (ushort)((name.Length + 1) * 2),
            Buffer = Marshal.StringToHGlobalUni(name)
        };
        IntPtr buffer = IntPtr.Zero;
        try {
            int count;
            uint status = LsaEnumerateAccountsWithUserRight(policy, ref right, out buffer, out count);
            if (status == 0x8000001A) return new SecurityIdentifier[0]; // STATUS_NO_MORE_ENTRIES
            if (status != 0) throw new InvalidOperationException("LsaEnumerateAccountsWithUserRight: " + status);
            var sids = new SecurityIdentifier[count];
            for (int i = 0; i < count; i++) {
                // LSA_ENUMERATION_INFORMATION contains one PSID.
                sids[i] = new SecurityIdentifier(Marshal.ReadIntPtr(buffer, i * IntPtr.Size));
            }
            return sids;
        } finally {
            if (buffer != IntPtr.Zero) LsaFreeMemory(buffer);
            Marshal.FreeHGlobal(right.Buffer);
        }
    }
}
'@ -ErrorAction Stop
$rights = [HeyaLsaRights]::ReadBatchRights()
WriteAccess ((HasSid $rights[0]) -and -not (HasSid $rights[1]))
`;

const seceditAccessScript = batchPolicyPrelude + String.raw`
function ExportRights([switch]$Merged) {
  $cfg = Join-Path $dir ([Guid]::NewGuid().ToString('N') + '.inf')
  $exportArgs = @('/export', '/cfg', $cfg, '/areas', 'USER_RIGHTS', '/log', (Join-Path $dir 'export.log'), '/quiet')
  if ($Merged) { $exportArgs += '/mergedpolicy' }
  try {
    & (Join-Path ([Environment]::SystemDirectory) 'secedit.exe') @exportArgs 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) { return }
    $inRights = $false
    $rights = @{}
    foreach ($line in (Get-Content -LiteralPath $cfg)) {
      if ($line.Trim() -eq '[Privilege Rights]') { $inRights = $true; continue }
      if (-not $inRights) { continue }
      if ($line -match '^\s*\[') { break }
      if ($line -match '^\s*(Se(?:Deny)?BatchLogonRight)\s*=(.*)$') {
        $rights[$Matches[1]] = $Matches[2]
      }
    }
    if ($inRights) { return $rights }
  } catch { }
}
function HasRight($entries) {
  $unresolved = $false
  foreach ($entry in ($entries -split ',')) {
    $account = $entry.Trim().TrimStart('*')
    if (-not $account) { continue }
    try {
      if ($account -match '^S-1-') {
        $sid = [Security.Principal.SecurityIdentifier]::new($account)
      } else {
        $sid = [Security.Principal.NTAccount]::new($account).Translate([Security.Principal.SecurityIdentifier])
      }
      if (HasSid @($sid)) { return $true }
    } catch { $unresolved = $true }
  }
  if (-not $unresolved) { return $false }
}
$batchLogon = $null
$dir = Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString('N'))
try {
  [IO.Directory]::CreateDirectory($dir) | Out-Null
  $rights = ExportRights -Merged
  if ($null -eq $rights) { $rights = ExportRights }
  if ($null -ne $rights) {
    $allowed = HasRight $rights['SeBatchLogonRight']
    $denied = HasRight $rights['SeDenyBatchLogonRight']
    if ($denied -eq $true -or $allowed -eq $false) { $batchLogon = $false }
    elseif ($allowed -eq $true -and $denied -eq $false) { $batchLogon = $true }
  }
} catch { }
finally {
  Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
}
WriteAccess $batchLogon
`;

const ordinaryUserHint = '普通用户可在登录后手动启动 heya daemon';
export const logonAutostartHint = '这台电脑上 Heya 要登录后才运行（普通账号）';

// INTERACTIVE also covers remote interactive logons. A batch or service token
// can have a nonzero session ID without being an interactive logon token.
export function windowsInteractiveLogon(run = windowsPowerShell): boolean {
  return run<boolean>(String.raw`
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $interactive = $null -ne ($identity.Groups | Where-Object { $_.Value -eq 'S-1-5-4' } | Select-Object -First 1)
    [Console]::WriteLine((ConvertTo-Json -InputObject $interactive -Compress))
  `, {});
}

export function windowsTaskStartDeferral(definition: TaskDefinition, configured: boolean, interactive = windowsInteractiveLogon) {
  if (definition.logon === 'Interactive' && !interactive()) return '已设好，下次登录时启动';
  return configured ? undefined : '开机自启已设好，完成 Heya 初始设置后可启动后台';
}

export function windowsTaskInstallAccess(checkOrdinaryPolicy = false, run = windowsPowerShell) {
  type Access = { administrator: boolean | null; batchLogon: boolean | null };
  const input = { checkOrdinaryPolicy };
  let access: Access;
  try {
    access = run<Access>(lsaAccessScript, input);
  } catch {
    try { access = run<Access>(seceditAccessScript, input); }
    catch { access = { administrator: null, batchLogon: null }; }
  }
  const { administrator, batchLogon } = access;
  const autostart: Autostart | null = administrator === null ? null : administrator ? 's4u' : 'logon';
  const hint = administrator === false ? null
    : administrator === null ? '无法检查当前 Windows 令牌的管理员权限'
    : batchLogon === false ? '当前 Windows 用户没有批处理登录权（SeBatchLogonRight）或被策略拒绝，请让管理员检查有效策略'
    : null;
  return { administrator, batchLogon, hint, autostart, warning: administrator === true && batchLogon === null
    ? '未能确认批处理登录权，按默认继续' : null };
}

const script = adminToken + String.raw`
try {
  $key = @{TaskName=$p.name;TaskPath='\'}
  if ($p.op -eq 'register') {
    $action = New-ScheduledTaskAction -Execute $p.executable -Argument $p.args -WorkingDirectory $p.cwd
    $principal = New-ScheduledTaskPrincipal -UserId $p.sid -LogonType $p.logon -RunLevel Limited
    if ($p.logon -eq 'Interactive') {
      $account = $identity.User.Translate([Security.Principal.NTAccount]).Value
      $trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
    } else {
      $trigger = New-ScheduledTaskTrigger -AtStartup
      $trigger.Delay = 'PT1M'
    }
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartInterval ([TimeSpan]::FromMinutes(1)) -RestartCount $p.restartCount
    Register-ScheduledTask @key -Action $action -Principal $principal -Trigger $trigger -Settings $settings -Force:([bool]$p.replace) | Out-Null
  } elseif ($p.op -eq 'enable') {
    Enable-ScheduledTask @key | Out-Null
  } elseif ($p.op -eq 'start') {
    Start-ScheduledTask @key
  } elseif ($p.op -eq 'stop') {
    Stop-ScheduledTask @key
  } elseif ($p.op -eq 'remove') {
    Unregister-ScheduledTask @key -Confirm:$false
  } elseif ($p.op -eq 'read') {
    try { $t = Get-ScheduledTask @key -ErrorAction Stop }
    catch {
      if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }
      $t = $null
    }
    if ($null -eq $t) { [Console]::WriteLine('{"ok":true,"task":null}'); return }
    $i = Get-ScheduledTaskInfo -InputObject $t
    function ResolveSid([string]$account) {
      if (-not $account) { return $null }
      if ($account -match '^S-1-') { return $account }
      try { return [Security.Principal.NTAccount]::new($account).Translate([Security.Principal.SecurityIdentifier]).Value }
      catch { return '' }
    }
    $sid = ResolveSid $t.Principal.UserId
    function Seconds($value) {
      if ($null -eq $value -or $value -eq '') { return $null }
      [Xml.XmlConvert]::ToTimeSpan($value).TotalSeconds
    }
    $a = @($t.Actions)[0]
    $b = @($t.Triggers)[0]
    $s = $t.Settings
    $triggerSid = if ($b.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger') { ResolveSid $b.UserId } else { $null }
    $delay = Seconds $b.Delay
    if ($null -eq $delay -and $triggerSid) { $delay = 0 }
    $definition = @{
      name=[string]$t.TaskName; sid=$sid; logon=[string]$t.Principal.LogonType; level=[string]$t.Principal.RunLevel
      executable=$a.Execute; args=$a.Arguments; cwd=$a.WorkingDirectory; actionCount=@($t.Actions).Count
      execAction=($a.CimClass.CimClassName -eq 'MSFT_TaskExecAction')
      triggerCount=@($t.Triggers).Count; boot=($b.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger')
      delay=$delay; triggerSid=$triggerSid; triggerEnabled=$b.Enabled; enabled=$s.Enabled; allowDemand=$s.AllowDemandStart
      unrestrictedTrigger=(-not $b.StartBoundary -and -not $b.EndBoundary -and -not $b.Repetition.Interval -and
        (-not $b.ExecutionTimeLimit -or (Seconds $b.ExecutionTimeLimit) -eq 0))
      onlyIdle=$s.RunOnlyIfIdle; onlyNetwork=$s.RunOnlyIfNetworkAvailable
      disallowBattery=$s.DisallowStartIfOnBatteries; stopOnBattery=$s.StopIfGoingOnBatteries
      timeLimit=(Seconds $s.ExecutionTimeLimit); instances=[string]$s.MultipleInstances
      restartInterval=(Seconds $s.RestartInterval); restartCount=$s.RestartCount
    }
    $task = @{status=[string]$t.State; lastResult=$i.LastTaskResult; definition=$definition}
    [Console]::WriteLine((ConvertTo-Json -InputObject @{ok=$true; task=$task} -Compress -Depth 4)); return
  }
  [Console]::WriteLine('{"ok":true}')
} catch {
  $denied = $_.CategoryInfo.Category -eq 'PermissionDenied' -or $_.FullyQualifiedErrorId -match '0x80070005|0x80070522|0x80070569'
  [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{ok=$false; denied=$denied; administrator=$administrator; message=$_.Exception.Message; hresult=$_.Exception.HResult}))
}
`;

export function windowsTaskScheduler(run = windowsPowerShell): TaskScheduler {
  function call(op: string, input: {name: string; replace?: boolean}): TaskInspection | null {
    const result = run<{ ok: boolean; denied?: boolean; administrator?: boolean; message?: string; hresult?: number; task?: TaskInspection | null }>(script, { ...input, op });
    if (!result.ok) {
      const detail = [Number.isInteger(result.hresult) ? 'HRESULT 0x' + (result.hresult! >>> 0).toString(16).padStart(8, '0') : '',
        typeof result.message === 'string' ? redact(result.message).slice(0, 1000) : ''].filter(Boolean).join(' ');
      const diagnostic = detail ? '：' + detail : '';
      if (result.denied) {
        const hint = result.administrator === false ? ordinaryUserHint
          : '当前终端已具有管理员权限，请检查任务权限及允许或拒绝批处理登录的有效策略。';
        throw new Error('任务计划程序拒绝访问。' + hint + diagnostic);
      }
      throw new Error('任务计划程序操作失败（' + op + '）' + diagnostic);
    }
    if (op === 'read' && result.task === undefined) throw new Error('任务计划程序未返回任务状态');
    return result.task ?? null;
  }
  return { read: name => call('read', { name }), register: (definition, replace) => { call('register', replace ? { ...definition, replace } : definition); },
    enable: name => { call('enable', { name }); }, start: name => { call('start', { name }); }, stop: name => { call('stop', { name }); }, remove: name => { call('remove', { name }); } };
}
