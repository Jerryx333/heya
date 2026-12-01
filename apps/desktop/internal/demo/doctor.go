//go:build js && wasm

package demo

import (
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// demoDoctor is the check-up the website's demo heya answers: one
// failure and one warning among the passes, so the page can show what a
// friend would see.
func demoDoctor(now time.Time, answer bool) []heyaapi.DoctorCheck {
	checks := []heyaapi.DoctorCheck{
		{ID: "daemon", Status: "ok", Title: "后台在跑", Detail: "Heya 连得上这台 Mac 的后台。", // l10n:content 演示数据
			Data: map[string]any{"version": "0.3.25"}},
		{ID: "herdr", Status: "ok", Title: "Agent 用的终端在跑", Detail: "已装好，服务应答正常。", // l10n:content 演示数据
			Data: map[string]any{"version": "0.3.25"}},
		{ID: "account", Status: "ok", Title: "Heya 账号已登录", Detail: "许可有效，三天内连过服务器。"}, // l10n:content 演示数据
		{ID: "agent-cli", Status: "warn", Title: "任务用的 Agent 和版本检查的不是同一个", // l10n:content 演示数据
			Detail: "版本检查用的是 /opt/homebrew/bin/codex，任务用的是 ~/.local/bin/codex。", // l10n:content 演示数据
			Fix:    "把旧的那份 codex 删掉，或者让它指向同一份；再点一次体检看是否一致。",                     // l10n:content 演示数据
			Action: "terminal",
			Data:   map[string]any{"check_version": "0.101.0", "run_version": "0.99.0", "whence": []string{"~/.local/bin/codex", "/opt/homebrew/bin/codex"}}},
		{ID: "agent-login", Status: "ok", Title: "Agent 已登录", Detail: "Codex 的登录还有效。"}, // l10n:content 演示数据
		{ID: "agent-start", Status: "fail", Title: "Agent 一启动就退出", // l10n:content 演示数据
			Detail: "等 15 秒也没有起来，退出码 0，屏幕是空的。",                                                        // l10n:content 演示数据
			Fix:    "终端启动配置（~/.zshrc、~/.zprofile 等）可能有一行清空了命令参数（例如 set --），或者直接 exit 了；可以先把那一行注释掉试试。", // l10n:content 演示数据
			Action: "terminal",
			Data: map[string]any{"exit_code": 0, "signal": "SIGTERM", "reason": "empty_screen", "count": 5,
				"screen": []string{"$ codex", ""}}},
		{ID: "tasks-stuck", Status: "ok", Title: "没有卡住的任务", Detail: "排队 0 个，最近一小时没有 Agent 异常退出。", // l10n:content 演示数据
			Data: map[string]any{"queued": 0, "stuck": 0, "agent_exited": 0}},
		{ID: "network", Status: "ok", Title: "网络正常", Detail: "更新地址和中转站都能连上。"}, // l10n:content 演示数据
		{ID: "permissions", Status: "ok", Title: "权限齐了", Detail: "完全磁盘访问、屏幕录制、辅助功能都给了。", // l10n:content 演示数据
			Data: map[string]any{"permissions": map[string]any{"full_disk_access": "granted", "screen_recording": "granted", "accessibility": "granted"}}},
	}
	if answer {
		checks = append(checks, heyaapi.DoctorCheck{ID: "agent-answer", Status: "ok", Title: "Agent 答了一句", // l10n:content 演示数据
			Detail: "它回了一个词，说明能正常干活。"}) // l10n:content 演示数据
	}
	return checks
}
