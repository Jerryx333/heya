package main

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/ui/kit"
)

// TestSettingsPermissionsTab: Settings → Permissions lists each process's
// permissions, granted and not, with a way to the System Settings pane.
func TestSettingsPermissionsTab(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	for name, body := range map[string]string{
		"herdr-core.json": `{"responsible":"/Users/example/.local/bin/herdr-core","checkedAt":1793776917038,"permissions":{"fullDiskAccess":"denied","screenRecording":"granted","accessibility":"granted"}}`,
		"node.json":       `{"responsible":"/opt/homebrew/bin/node","checkedAt":1793776917038,"permissions":{"fullDiskAccess":"granted","screenRecording":"denied","accessibility":"unknown"}}`,
	} {
		if err := os.WriteFile(filepath.Join(h.privacy, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	tt := h.settings(t)
	h.a.settingsTab = tabPermissions
	h.a.selectSettings()
	for range 50 {
		if len(h.a.state.Snapshot().Privacy) == 2 {
			break
		}
		tt.Frame()
	}
	tt.Frame()
	mustLabel(t, tt, "任务会话")
	mustLabel(t, tt, "Heya 后台")
	mustLabel(t, tt, "没给")
	mustLabel(t, tt, "读不到")
	// One line says how many are missing; each says what uses it.
	mustLabel(t, tt, "还缺 2 项，下面标「没给」的就是；点「打开系统设置」会直接跳到那一项，打开开关后回到这里会自动刷新。")
	mustLabel(t, tt, "截图、看屏幕上有什么。没给的话，截出来只有桌面背景。")
	// Heya.app's own: notifications are only known once one was sent; no
	// Automation row without Ghostty (a test has none).
	mustLabel(t, tt, "Heya 应用")
	mustLabel(t, tt, "还不知道，发一条才知道")
	mustLabel(t, tt, "发一条测试通知")
	if hasLabel(tt, "自动化（Ghostty）") {
		t.Fatal("没接上 Ghostty 查询时不该有自动化这一行")
	}
	// Opening Permissions asks the daemon to check again.
	if _, err := os.Stat(filepath.Join(h.privacy, ".refresh")); err != nil {
		t.Fatal("没有请 daemon 重新检查")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/settings-permissions.png")
	}
}

// TestPrivacyGuide: 「打开系统设置」 on a process that is on this disk sets the
// panel to it, and the panel shows that process to drag; one that is
// not on this disk gets no panel.
func TestPrivacyGuide(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	dir := t.TempDir()
	app := filepath.Join(dir, "Python.app", "Contents", "MacOS")
	if err := os.MkdirAll(app, 0o700); err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(app, "Python")
	if err := os.WriteFile(bin, nil, 0o700); err != nil {
		t.Fatal(err)
	}
	if got := privacyDragPath(bin); got != filepath.Join(dir, "Python.app") {
		t.Fatalf("app 里的程序该拖 app：%q", got)
	}
	if got := privacyDragPath("/nowhere/herdr-core") + privacyDragPath("node") + privacyDragPath(filepath.Join(app, "gone")); got != "" {
		t.Fatalf("盘上没有的不该能拖：%q", got)
	}
	h.a.showPrivacyGuide(privacyGuide{"/nowhere/herdr-core", "accessibility", "辅助功能"})
	if h.a.grant.responsible != "" {
		t.Fatal("盘上没有的程序不该出引导")
	}
	bin = filepath.Join(dir, "node")
	if err := os.WriteFile(bin, nil, 0o700); err != nil {
		t.Fatal(err)
	}
	body := `{"responsible":"` + bin + `","checkedAt":1793776917038,"permissions":{"fullDiskAccess":"granted","screenRecording":"denied","accessibility":"granted"}}`
	if err := os.WriteFile(filepath.Join(h.privacy, "node.json"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	tt := h.settings(t)
	h.a.settingsTab = tabPermissions
	h.a.selectSettings()
	for range 50 {
		if len(h.a.state.Snapshot().Privacy) == 1 {
			break
		}
		tt.Frame()
	}
	tt.Frame()
	mustClick(t, tt, "打开系统设置")
	tt.Frame()
	if h.a.grant != (privacyGuide{bin, "screenRecording", ""}) {
		t.Fatalf("引导没指向点的那一项：%+v", h.a.grant)
	}
	guide := ui.NewTester(h.a.privacyGuideView, privacyGuideWidth, privacyGuideHeight)
	guide.Frame()
	mustLabel(t, guide, "node")
	mustLabel(t, guide, "把左边这个拖进系统设置的「屏幕录制」列表")
	mustLabel(t, guide, "完成")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, guide, dir+"/settings-permissions-guide.png")
	}
}

// TestPermissionsOfHeyaItself: the notification row follows how the
// last notification went, and the Automation row what macOS says of Ghostty;
// only 「现在申请」 lets macOS ask.
func TestPermissionsOfHeyaItself(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	var mu sync.Mutex
	var asked []bool
	answer := "ask"
	h.a.automation = func(bundle string, ask bool) string {
		mu.Lock()
		defer mu.Unlock()
		if bundle != "com.mitchellh.ghostty" {
			t.Errorf("问的不是 Ghostty：%q", bundle)
		}
		asked = append(asked, ask)
		return answer
	}
	settle := func(want string) {
		t.Helper()
		for range 200 {
			h.a.mu.Lock()
			got := h.a.automationState
			h.a.mu.Unlock()
			if got == want {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatalf("自动化没读成 %q", want)
	}
	tt := h.settings(t)
	h.a.settingsTab = tabPermissions
	h.a.selectSettings()
	settle("ask")
	tt.Frame()
	mustLabel(t, tt, "自动化（Ghostty）")
	mustLabel(t, tt, "还没问过")
	mu.Lock()
	if len(asked) != 1 || asked[0] {
		t.Fatalf("打开页面只查不问：%v", asked)
	}
	answer = "denied"
	mu.Unlock()
	mustClick(t, tt, "现在申请")
	settle("denied")
	tt.Frame()
	mu.Lock()
	if len(asked) != 2 || !asked[1] {
		t.Fatalf("点了申请才让系统问：%v", asked)
	}
	mu.Unlock()
	// Denied: Automation and the notification both count as missing.
	h.a.notificationResult("test", mygo.ErrNotificationsDenied)
	tt.Frame()
	mustLabel(t, tt, "还缺 2 项，下面标「没给」的就是；点「打开系统设置」会直接跳到那一项，打开开关后回到这里会自动刷新。")
	h.a.notificationResult("test", nil)
	h.a.mu.Lock()
	h.a.automationState = "closed"
	h.a.mu.Unlock()
	tt.Frame()
	mustLabel(t, tt, "Ghostty 开着才查得到")
	if hasLabel(tt, "发一条测试通知") {
		t.Fatal("通知发成了就不用再试")
	}
}

// TestPermissionsOnAMacWithoutDaemon: a Mac that runs no tasks says
// so, not two groups of 「还没读到」 (老板以为权限丢了); a daemon whose records
// are not in yet still shows its groups.
func TestPermissionsOnAMacWithoutDaemon(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	view := func(snapshot appstate.Snapshot) *ui.Tester {
		tt := ui.NewTester(func(c *ui.Context) {
			kit.UsePalette(c)
			ui.Column(c).Fill().Padding(20).Gap(16).Children(func() { h.a.permissions.View(c, snapshot) })
		}, 760, 620)
		tt.Frame()
		return tt
	}
	tt := view(appstate.Snapshot{PrivacyNoDaemon: true})
	mustLabel(t, tt, "这台 Mac 没装 Heya 的后台，任务不在这台跑，所以这里没有任务用的权限要给。任务在哪台 Mac 跑，就到那台的 Heya 里看。")
	mustLabel(t, tt, "Heya 应用")
	if hasLabel(tt, "任务会话") || hasLabel(tt, "还没读到：Heya 启动、开任务会话时会记下") {
		t.Fatalf("不跑任务的电脑不该列任务的权限：%q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/settings-permissions-no-daemon.png")
	}
	tt = view(appstate.Snapshot{})
	mustLabel(t, tt, "任务会话")
	mustLabel(t, tt, "还没读到：Heya 启动、开任务会话时会记下")
	// Records without a LaunchAgent (a daemon started by hand) are shown too.
	tt = view(appstate.Snapshot{PrivacyNoDaemon: true, Privacy: []appstate.Privacy{{Responsible: "/x/node", Permissions: map[string]string{"fullDiskAccess": "granted", "screenRecording": "granted", "accessibility": "granted"}}}})
	mustLabel(t, tt, "Heya 后台")
}

// TestPermissionsRecheckOnReturn: coming back from System Settings to
// Permissions asks heya to check again.
func TestPermissionsRecheckOnReturn(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	request := filepath.Join(h.privacy, ".refresh")
	h.a.settingsOpen, h.a.settingsTab = true, tabAIs
	h.a.setFront(false)
	h.a.setFront(true)
	time.Sleep(100 * time.Millisecond)
	if _, err := os.Stat(request); err == nil {
		t.Fatal("不在权限页，切回来不该请 heya 重读")
	}
	h.a.settingsTab = tabPermissions
	h.a.setFront(false)
	h.a.setFront(true)
	for range 50 {
		if _, err := os.Stat(request); err == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("在权限页切回 Heya，没有请 heya 重读")
}
