package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

func currentTokenElevated() (bool, error) {
	token, err := syscall.OpenCurrentProcessToken()
	if err != nil {
		return false, err
	}
	defer token.Close()
	var value, length uint32
	err = syscall.GetTokenInformation(token, 20, (*byte)(unsafe.Pointer(&value)), 4, &length)
	return value != 0, err
}

const elevatedTaskScript = `
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\ScheduledTasks\ScheduledTasks.psd1')
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User.Value
if ($sid -cne $env:HEYA_TASK_SID) { throw 'Task owner mismatch' }
$key = @{TaskName=$env:HEYA_TASK_NAME;TaskPath='\'}
try { $old = Get-ScheduledTask @key }
catch { if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw }; $old = $null }
function Owner($t) {
  if ($t.Principal.UserId -match '^S-1-') { return $t.Principal.UserId }
  return ([Security.Principal.NTAccount]::new($t.Principal.UserId)).Translate([Security.Principal.SecurityIdentifier]).Value
}
` + legacyTaskRemoval + `
if ($old -and (Owner $old) -cne $sid) { throw 'Existing task owner mismatch' }
if ($env:HEYA_TASK_VERB -eq 'uninstall') {
  if ($old) { Unregister-ScheduledTask @key -Confirm:$false }
  return
}
function Matches($t) {
  $a = @($t.Actions)[0]
  $b = @($t.Triggers)[0]
  return ((Owner $t) -ceq $sid -and $t.Principal.LogonType -eq 'S4U' -and
    $t.Principal.RunLevel -eq 'Limited' -and @($t.Actions).Count -eq 1 -and
    $a.Execute -ieq $env:HEYA_TASK_EXE -and $a.Arguments -ceq $env:HEYA_TASK_ARGS -and
    $a.WorkingDirectory -ieq $env:HEYA_TASK_CWD -and @($t.Triggers).Count -eq 1 -and
    $b.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' -and $b.Delay -eq 'PT1M')
}
if ($old -and (Matches $old)) { return }
if ($old -and $old.State -in 'Running','Queued') { throw 'Existing task must be stopped first' }
$action = New-ScheduledTaskAction -Execute $env:HEYA_TASK_EXE -Argument $env:HEYA_TASK_ARGS -WorkingDirectory $env:HEYA_TASK_CWD
$principal = New-ScheduledTaskPrincipal -UserId $sid -LogonType S4U -RunLevel Limited
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = 'PT1M'
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -RestartInterval ([TimeSpan]::FromMinutes(1)) -RestartCount 255
Register-ScheduledTask @key -Action $action -Principal $principal -Trigger $trigger -Settings $settings -Force | Out-Null
if (-not (Matches (Get-ScheduledTask @key))) { throw 'Registered task mismatch' }
`

func elevatedTask(root, home, verb, sid string) error {
	if strings.ContainsAny(root, "%\"\r\n") {
		return fmt.Errorf("invalid scheduled task path")
	}
	exe := filepath.Join(root, hostImage)
	if err := checkPath(exe, false); err != nil {
		return err
	}
	var buffer [32768]uint16
	length, _, err := syscall.NewLazyDLL("kernel32.dll").NewProc("GetSystemWindowsDirectoryW").
		Call(uintptr(unsafe.Pointer(&buffer[0])), uintptr(len(buffer)))
	if length == 0 || length >= uintptr(len(buffer)) {
		return fmt.Errorf("GetSystemWindowsDirectoryW: %w", err)
	}
	windows := syscall.UTF16ToString(buffer[:length])
	system := filepath.Join(windows, "System32")
	ps := filepath.Join(system, "WindowsPowerShell", "v1.0")
	name := sha256.Sum256([]byte(sid + "\x00" + strings.ToLower(home)))
	key := sha256.Sum256([]byte(sid))
	encoded, err := binary.Append(nil, binary.LittleEndian, utf16.Encode([]rune(elevatedTaskScript)))
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(ps, "powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive",
		"-EncodedCommand", base64.StdEncoding.EncodeToString(encoded))
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
	cmd.Dir = system
	cmd.Env = []string{
		"SystemRoot=" + windows, "windir=" + windows, "PATH=" + system,
		"PSModulePath=" + filepath.Join(ps, "Modules"),
		"HEYA_TASK_SID=" + sid, "HEYA_TASK_NAME=ai.heya." + hex.EncodeToString(name[:16]),
		"HEYA_TASK_VERB=" + verb, "HEYA_TASK_EXE=" + exe, "HEYA_TASK_CWD=" + root,
		"HEYA_TASK_ARGS=service " + hex.EncodeToString(key[:16]),
		legacyTaskEnvironment(root, home, sid),
	}
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	return cmd.Run()
}
