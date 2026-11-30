// One PowerShell process serves repeated, credential-free checks over private stdio.
export const hcIdentityScript = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class HcPipeIdentity {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool WaitNamedPipe(string path, uint milliseconds);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetNamedPipeServerProcessId(SafeFileHandle pipe, out uint pid);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern SafeFileHandle OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool GetProcessTimes(SafeFileHandle process, out long created, out long exited, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern uint WaitForSingleObject(SafeFileHandle process, uint milliseconds);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool QueryFullProcessImageName(SafeFileHandle process, uint flags, StringBuilder path, ref uint length);
  [DllImport("advapi32.dll", SetLastError=true)]
  static extern bool OpenProcessToken(SafeFileHandle process, uint access, out SafeFileHandle token);

  public static string Check(string pipePath, string sid, string image, string cached) {
    // SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS prevents server impersonation.
    SafeFileHandle connection;
    int error;
    var deadline = DateTime.UtcNow.AddMilliseconds(500);
    while (true) {
      connection = CreateFile(pipePath, 0xc0000000, 0, IntPtr.Zero, 3, 0x00100000, IntPtr.Zero);
      error = Marshal.GetLastWin32Error();
      if (!connection.IsInvalid) break;
      connection.Dispose();
      if (error == 2) return "";
      if (error != 231 || DateTime.UtcNow >= deadline || !WaitNamedPipe(pipePath, 100)) throw new Win32Exception(error);
    }
    using (var pipe = connection) {
      uint pid;
      if (!GetNamedPipeServerProcessId(pipe, out pid)) throw new Win32Exception();
      // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION.
      using (var process = OpenProcess(0x00101000, false, pid)) {
        if (process.IsInvalid) throw new Win32Exception();
        long created, exited, kernel, user;
        if (!GetProcessTimes(process, out created, out exited, out kernel, out user)) throw new Win32Exception();
        string identity = pid.ToString() + ":" + created.ToString();
        if (identity != cached) {
          uint length = 32768;
          var path = new StringBuilder((int)length);
          if (!QueryFullProcessImageName(process, 0, path, ref length)) throw new Win32Exception();
          if (!String.Equals(path.ToString(), image, StringComparison.OrdinalIgnoreCase)) return null;
          SafeFileHandle token;
          if (!OpenProcessToken(process, 8, out token)) throw new Win32Exception();
          using (token)
          using (var owner = new WindowsIdentity(token.DangerousGetHandle())) {
            if (!String.Equals(owner.User.Value, sid, StringComparison.Ordinal)) return null;
          }
        }
        // WAIT_TIMEOUT means the process is still alive.
        return WaitForSingleObject(process, 0) == 258 ? identity : null;
      }
    }
  }
}
'@
$cache = @{}
while ($null -ne ($line = [Console]::ReadLine())) {
  $p = ConvertFrom-Json -InputObject $line
  $key = $p.address + '|' + $p.sid + '|' + $p.image
  try {
    if ($p.reset) { $cache.Remove($key) }
    $identity = [HcPipeIdentity]::Check($p.address, $p.sid, $p.image, $cache[$key])
    if ($identity) { $cache[$key] = $identity } else { $cache.Remove($key) }
    if ($null -eq $identity) { [Console]::WriteLine('0') }
    elseif ($identity.Length -eq 0) { [Console]::WriteLine('2') }
    else { [Console]::WriteLine('1') }
  } catch {
    $cache.Remove($key)
    [Console]::WriteLine('0')
  }
}
`;
