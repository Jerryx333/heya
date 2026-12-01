package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/report"
	"heya/apps/desktop/locales"
)

// doctorSample is a check-up with a warning and a failure, as the page and
// the feedback dialog show them.
func doctorSample(answer bool) heyaapi.DoctorReport {
	checks := []heyaapi.DoctorCheck{
		{ID: "daemon", Status: "ok", Title: "后台在跑", Detail: "Heya 连得上这台 Mac 的后台。", Data: map[string]any{"version": "0.3.25"}},
		{ID: "herdr", Status: "ok", Title: "Agent 用的终端在跑", Detail: "已装好。"},
		{ID: "account", Status: "ok", Title: "Heya 账号已登录", Detail: "许可有效。"},
		{ID: "agent-cli", Status: "warn", Title: "任务用的 Agent 和版本检查的不是同一个",
			Detail: "检查用的是 /opt/homebrew/bin/codex，任务用的是 ~/.local/bin/codex。",
			Fix:    "把旧的那份 codex 删掉，或让它指向同一份。", Action: "terminal",
			Data: map[string]any{"check_version": "0.101.0", "run_version": "0.99.0"}},
		{ID: "agent-login", Status: "fail", Title: "Agent 没登录", Detail: "Codex 的登录过期了。",
			Fix: "重新登录一下。", Action: "login"},
		{ID: "agent-start", Status: "fail", Title: "Agent 一启动就退出",
			Detail: "等 15 秒也没有起来，退出码 0，屏幕是空的。",
			Fix:    "终端启动配置（~/.zshrc、~/.zprofile 等）可能有一行清空了命令参数（例如 set --）；可以先把那一行注释掉试试。",
			Action: "terminal",
			Data:   map[string]any{"exit_code": 0, "reason": "empty_screen", "count": 5, "screen": []string{"$ codex", ""}}},
		{ID: "tasks-stuck", Status: "ok", Title: "没有卡住的任务", Detail: "排队 0 个。"},
		{ID: "network", Status: "ok", Title: "网络正常", Detail: "更新地址和中转站都能连上。"},
		{ID: "permissions", Status: "ok", Title: "权限齐了", Detail: "三项都给了。"},
	}
	if answer {
		checks = append(checks, heyaapi.DoctorCheck{ID: "agent-answer", Status: "ok", Title: "Agent 答了一句", Detail: "它回了一个词。"})
	}
	// heya reports the engine's version; the page shows the App's.
	return heyaapi.DoctorReport{At: testNow.UTC().Format("2006-01-02T15:04:05.000Z07:00"), Version: "0.1.0", Checks: checks}
}

func withDoctor(api *testAPI) {
	api.doctor = func(_ context.Context, answer bool) (heyaapi.DoctorReport, error) {
		return doctorSample(answer), nil
	}
}

// TestDoctorSectionRunsAndShowsFixes: Settings → Feedback starts the
// check-up, lists each item with a status that is not color alone, and keeps
// fix and buttons under the failures and warnings. 试答一句 asks for the
// Agent's answer.
func TestDoctorSectionRunsAndShowsFixes(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	withReports(t, h)
	withDoctor(h.api)
	h.a.settingsTab = tabFeedback
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	mustLabel(t, tt, "体检 15:04")
	mustClick(t, tt, "重新体检")
	tt.Frame()
	for _, label := range []string{
		"✓", "后台在跑", "!", "任务用的 Agent 和版本检查的不是同一个",
		"×", "Agent 没登录", "去登录", "Agent 一启动就退出", "打开终端看看",
	} {
		mustLabel(t, tt, label)
	}
	// The heading carries Heya's own version, never the engine heya's.
	if !tt.HasText("Heya "+appVersion) || tt.HasText("Heya 0.1.0") {
		t.Fatalf("the check-up says %q, want the App's %s", tt.Texts(), appVersion)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "doctor-feedback.png"))
	}
	mustClick(t, tt, "重新体检")
	tt.Frame()
	h.api.mu.Lock()
	calls := len(h.api.doctorCalls)
	h.api.mu.Unlock()
	if calls < 2 {
		t.Fatalf("重新体检 did not run the check-up again: %d", calls)
	}
}

// TestFeedbackCarriesTheCheckUp: the dialog runs the check-up, shows
// what will go, and sends diagnostics.json cleaned by the whitelist with the
// words and the log.
func TestFeedbackCarriesTheCheckUp(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	f := withReports(t, h)
	withDoctor(h.api)
	h.a.showFeedback()
	tt := h.settings(t)
	tt.Frame()
	for i := 0; i < 20 && !h.a.checkup.DiagnosticsReady(); i++ {
		tt.Frame()
	}
	h.a.checkup.ShowDiagnostics()
	tt.Frame()
	for _, label := range []string{"附上体检结果", "体检结果", "Agent 一启动就退出", "会和反馈一起发出去的内容："} {
		mustLabel(t, tt, label)
	}
	tt.Type("一启动就退出，试了好几次。")
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "doctor-feedback-dialog.png"))
	}
	scrollTo(tt, "发送")
	tt.Frame()
	mustClick(t, tt, "发送")
	tt.Frame()
	if len(f.sent) != 1 || f.sent[0].Kind != "feedback" || f.sent[0].Log == "" {
		t.Fatalf("sent %+v", f.sent)
	}
	var found bool
	for _, file := range f.sent[0].Files {
		if file.Name != report.DiagnosticsName {
			continue
		}
		found = true
		for _, want := range []string{`"id": "agent-start"`, `"status": "fail"`, `"exit_code": 0`, `"screen"`, `"reason": "empty_screen"`,
			`"version": "0.1.0"`, `"appVersion": "` + appVersion + `"`} {
			if !strings.Contains(file.Text, want) {
				t.Fatalf("diagnostics lost %s:\n%s", want, file.Text)
			}
		}
		for _, unwanted := range []string{`"title"`, `"detail"`, `"fix"`, "jane@example.com", "/Users/jane"} {
			if strings.Contains(file.Text, unwanted) {
				t.Fatalf("diagnostics kept %s:\n%s", unwanted, file.Text)
			}
		}
	}
	if !found {
		t.Fatalf("no diagnostics.json: %+v", f.sent[0].Files)
	}
	mustLabel(t, tt, "已发送 ✓")
}

// TestFeedbackDialogFitsWindowWithCheckUp: at 1200×760 the check-up
// list and its JSON preview scroll inside the feedback dialog, and 取消 and
// 发送 stay visible at its foot, so a friend can send what they saw.
func TestFeedbackDialogFitsWindowWithCheckUp(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	f := withReports(t, h)
	withDoctor(h.api)
	tt := ui.NewTester(h.a.settingsView, 1200, 760)
	h.a.showFeedback()
	tt.Frame()
	tt.Type("一启动就退出，试了好几次。")
	for i := 0; i < 20 && !h.a.checkup.DiagnosticsReady(); i++ {
		tt.Frame()
	}
	h.a.checkup.ShowDiagnostics()
	tt.Frame()
	// The page scrolls: the failed start and the send button are reachable,
	// and 发送 is visible once scrolled to.
	scrollTo(tt, "Agent 一启动就退出")
	tt.Frame()
	if start, ok := tt.Find("Agent 一启动就退出"); !ok || start.W <= 0 || start.H <= 0 {
		t.Fatalf("the check-up page did not scroll to its failed start: %+v (%v)", start, ok)
	}
	scrollTo(tt, "发送")
	tt.Frame()
	send, ok := tt.Find("发送")
	if !ok || send.W <= 0 || send.H <= 0 || send.Y < 0 || send.Y+send.H > 760 {
		t.Fatalf("发送 is not visible in a 1200×760 window: %+v (%v)", send, ok)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "doctor-feedback-page-1200x760.png"))
	}
	mustClick(t, tt, "发送")
	tt.Frame()
	if len(f.sent) != 1 || f.sent[0].Kind != "feedback" {
		t.Fatalf("the visible 发送 sent %+v", f.sent)
	}
}

// TestSettingsFeedbackScrollsToTheLastCheck: on Settings → 反馈 the
// page's own scroll reaches the check-up's last item in a 900×760 window.
func TestSettingsFeedbackScrollsToTheLastCheck(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	withReports(t, h)
	withDoctor(h.api)
	h.a.settingsTab = tabFeedback
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	mustClick(t, tt, "重新体检")
	for i := 0; i < 20 && !tt.HasText("Agent 一启动就退出"); i++ {
		tt.Frame()
	}
	tt.Scroll(600, 500, 0, 4000)
	tt.Frame()
	last, ok := tt.Find("权限齐了")
	if !ok || last.W <= 0 || last.H <= 0 || last.Y < 0 || last.Y+last.H > 760 {
		t.Fatalf("the last check is not reachable by scrolling: %+v (%v)", last, ok)
	}
}

// TestTaskStartExitOffersCheckUpAndFeedback: heya's taskStartExits
// report carries 体检 and 发送反馈 under it while it is the task's latest.
func TestTaskStartExitOffersCheckUpAndFeedback(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "起不来的任务", Status: "idle", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{
		{Kind: "owner", At: at(-5), Text: "做个任务"},
		// The mark decides, not the words: this notice says nothing of exits.
		{Kind: "report", At: at(-1), Text: "heya 放弃了这一轮。", StartExit: true},
	}}}
	withDoctor(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	withReports(t, h)
	tt := h.main(t)
	mustClick(t, tt, "起不来的任务")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	mustLabel(t, tt, "体检")
	mustLabel(t, tt, "发送反馈")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "doctor-task-buttons.png"))
	}
	mustClick(t, tt, "体检")
	if h.a.settingsTab != tabFeedback || !h.a.settingsOpen {
		t.Fatalf("体检 opened tab %q, settings %v", h.a.settingsTab, h.a.settingsOpen)
	}
	settings := h.settings(t)
	settings.Frame()
	mustLabel(t, settings, "Agent 一启动就退出")
	h.a.closeSettings()

	tt.Frame()
	mustClick(t, tt, "发送反馈")
	tt.Frame()
	if !h.a.settingsOpen || h.a.settingsTab != tabFeedback {
		t.Fatalf("发送反馈 opened settings %v on %q", h.a.settingsOpen, h.a.settingsTab)
	}
	if !h.a.checkup.FeedbackFocus() {
		t.Fatal("发送反馈 did not put the caret in the box")
	}
	settings = h.settings(t)
	settings.Frame()
	scrollTo(settings, "反馈")
	settings.Frame()
	mustLabel(t, settings, "反馈")
}

// TestDoctorActionLabelsAreExact: heya sends six action values and
// each gets its button, matched whole; anything else gets no button.
func TestDoctorActionLabelsAreExact(t *testing.T) {
	for _, c := range []struct{ action, label string }{
		{"login", "去登录"},
		{"account", "打开设备页"},
		{"privacy", "打开权限设置"},
		{"reinstall", "重新安装"},
		{"settings", "打开 Agent 设置"},
		{"tasks", "打开任务页"},
		{"terminal", "打开终端看看"},
	} {
		label, ok := doctorActionLabel(c.action)
		if !ok || label != c.label {
			t.Errorf("%q: got %q %v, want %q", c.action, label, ok, c.label)
		}
	}
	for _, action := range []string{"", "open", "http://example.com", "log-in", "Settings"} {
		if label, ok := doctorActionLabel(action); ok {
			t.Errorf("%q got a button %q; only the seven exact values have one", action, label)
		}
	}
}

// TestDoctorActionOpensHeyaPages: privacy opens Settings on 权限,
// settings on Agent, and a value this Heya does not know changes nothing.
func TestDoctorActionOpensHeyaPages(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.settingsTab = tabFeedback
	h.a.selectSettings()
	h.a.doctorAction(heyaapi.DoctorCheck{Action: "privacy"}, "privacy")
	if !h.a.settingsOpen || h.a.settingsTab != tabPermissions {
		t.Fatalf("privacy opened tab %q, settings %v", h.a.settingsTab, h.a.settingsOpen)
	}
	h.a.doctorAction(heyaapi.DoctorCheck{Action: "settings"}, "settings")
	if !h.a.settingsOpen || h.a.settingsTab != tabAIs {
		t.Fatalf("settings opened tab %q, settings %v", h.a.settingsTab, h.a.settingsOpen)
	}
	h.a.doctorAction(heyaapi.DoctorCheck{Action: "account"}, "account")
	if !h.a.settingsOpen || h.a.settingsTab != tabDevices {
		t.Fatalf("account opened tab %q, settings %v", h.a.settingsTab, h.a.settingsOpen)
	}
	h.a.doctorAction(heyaapi.DoctorCheck{Action: "open"}, "open")
	if h.a.settingsTab != tabDevices {
		t.Fatalf("an unknown action changed the tab to %q", h.a.settingsTab)
	}
}

// TestDoctorActionTasksPicksNeedsYou: tasks chooses the Task heya named
// in data, else the first row of Needs you.
func TestDoctorActionTasksPicksNeedsYou(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	snapshot := appstate.Snapshot{Tasks: []heyaapi.Task{
		{ID: 3, Title: "做完了", Status: "idle", Column: "done"},
		{ID: 7, Title: "等你定", Status: "idle", Column: "you"},
		{ID: 9, Title: "卡住的", Status: "idle", Column: "running"},
	}}
	h.a.selectFirstNeed(snapshot)
	if h.a.sel != taskSel(7) {
		t.Fatalf("chose %q, want %q", h.a.sel, taskSel(7))
	}
	if got := doctorTaskID(heyaapi.DoctorCheck{Data: map[string]any{"taskId": float64(9)}}); got != 9 {
		t.Fatalf("taskId = %d", got)
	}
	if got := doctorTaskID(heyaapi.DoctorCheck{}); got != 0 {
		t.Fatalf("no taskId = %d", got)
	}
	none := appstate.Snapshot{Tasks: []heyaapi.Task{{ID: 3, Title: "做完了", Status: "idle", Column: "done"}}}
	h.a.selectFirstNeed(none)
	if h.a.sel != taskSel(7) {
		t.Fatalf("nothing waits; selection changed to %q", h.a.sel)
	}
}

// TestDoctorLoginAndInstallCommands: the Agent comes from heya's data,
// never from the words of the result.
func TestDoctorLoginAndInstallCommands(t *testing.T) {
	if got := doctorLoginCommand(heyaapi.DoctorCheck{}); got != "codex login" {
		t.Errorf("default login: %q", got)
	}
	// Words saying Claude do not count when data says nothing; data does.
	if got := doctorLoginCommand(heyaapi.DoctorCheck{Detail: "Claude Code 没登录，任务会停在登录窗口。"}); got != "codex login" {
		t.Errorf("words decided the Agent: %q", got)
	}
	if got := doctorLoginCommand(heyaapi.DoctorCheck{Data: map[string]any{"agent": "claude"}}); got != "claude auth login" {
		t.Errorf("Claude login: %q", got)
	}
	for _, c := range []struct {
		check heyaapi.DoctorCheck
		want  string
	}{
		{heyaapi.DoctorCheck{ID: "herdr"}, "curl -fsSL https://releases.herdr.dev/core/install.sh | sh"},
		{heyaapi.DoctorCheck{ID: "agent-cli", Data: map[string]any{"agent": "claude"}}, "curl -fsSL https://claude.ai/install.sh | bash"},
		{heyaapi.DoctorCheck{ID: "agent-cli", Data: map[string]any{"agent": "codex"}}, "curl -fsSL https://chatgpt.com/codex/install.sh | sh"},
	} {
		if got := doctorInstallCommand(doctorInstallTool(c.check)); got != c.want {
			t.Errorf("%+v: %q, want %q", c.check, got, c.want)
		}
	}
}

// TestOwnerBuildHasTheCheckUp: the owner's build (no reports) has its own 体检
// tab and the 体检 button under a start-exit give-up, but no 发送反馈.
func TestOwnerBuildHasTheCheckUp(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	if h.a.reports != "" || h.a.doctorTab() != tabFeedback {
		t.Fatalf("the owner's check-up lives on %q", h.a.doctorTab())
	}
	tt := h.settings(t)
	h.a.settingsTab = tabFeedback
	h.a.selectSettings()
	tt.Frame()
	if !hasLabel(tt, locales.SettingsRerunCheckup()) || hasLabel(tt, locales.ReportFeedbackButton()) {
		t.Fatalf("the owner's 体检 tab says %q", tt.Texts())
	}
}
