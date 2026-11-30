// 一次性改名过渡。移除本文件及其调用即可去掉旧计划任务名。
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"path/filepath"
	"strings"
)

func legacyTaskEnvironment(root, home, sid string) string {
	homes := []string{home, filepath.Join(root, "pal")}
	names := make([]string, 0, len(homes))
	for _, path := range homes {
		key := sha256.Sum256([]byte(sid + "\x00" + strings.ToLower(path)))
		names = append(names, "HeyaPal-"+hex.EncodeToString(key[:16]))
	}
	return "HEYA_RETIRED_TASKS=" + strings.Join(names, ",")
}

const legacyTaskRemoval = `
if ($env:HEYA_TASK_VERB -eq 'install') {
  foreach ($name in ($env:HEYA_RETIRED_TASKS -split ',')) {
    $legacyKey = @{TaskName=$name;TaskPath='\'}
    try { $legacy = Get-ScheduledTask @legacyKey }
    catch { if ($_.CategoryInfo.Category -eq 'ObjectNotFound') { continue }; throw }
    if ((Owner $legacy) -cne $sid) { throw 'Legacy task owner mismatch' }
    if ($legacy.State -in 'Running','Queued') {
      Stop-ScheduledTask @legacyKey
      if ((Get-ScheduledTask @legacyKey).State -in 'Running','Queued') { throw 'Legacy task is still stopping' }
    }
    Unregister-ScheduledTask @legacyKey -Confirm:$false
    try { Get-ScheduledTask @legacyKey | Out-Null; throw 'Legacy task is still registered' }
    catch { if ($_.CategoryInfo.Category -ne 'ObjectNotFound') { throw } }
  }
}
`
