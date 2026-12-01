package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// fakeStandby stands in for ~/.local/bin/heya-standby: status answers status
// --json, takeover makes this Mac the main one.
type fakeStandby struct {
	mu     sync.Mutex
	status string
	calls  []string
}

func (f *fakeStandby) run(_ context.Context, args ...string) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, strings.Join(args, " "))
	switch {
	case f.status == "":
		return nil, errors.New("heya-standby not installed")
	case args[0] == "handover":
		f.status = `{"this":"mac-a","peer":"mac-b","main":"mac-b","thisRuns":false,"peerReachable":true,"peerRuns":true,"syncedAt":""}`
		return []byte("[standby 11-03 15:30] 主机已交给 mac-b；这台的 Heya 经隧道连过去\n"), nil
	case args[0] == "takeover":
		f.status = `{"this":"mac-b","peer":"mac-a","main":"mac-b","thisRuns":true,"peerReachable":false,"peerRuns":false,"syncedAt":"2026-11-03 15:00:01 WIB"}`
		return []byte("[standby 11-03 15:20] 接管 heya，数据截至 2026-11-03 15:00:01 WIB\n[standby 11-03 15:21] heya 已在这台跑起来；Heya 和手机会连到这里\n"), nil
	}
	return []byte(f.status + "\n"), nil
}

// TestMainMacSwitch: Settings → Main Mac says which Mac runs heya; on the
// standby, with mac-a down, 设成主机 asks first, runs the takeover and shows its end.
func TestMainMacSwitch(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.standby.status = `{"this":"mac-b","peer":"mac-a","main":"","thisRuns":false,"peerReachable":false,"peerRuns":false,"syncedAt":"2026-11-03 15:00:01 WIB"}`
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabDevices
	h.a.selectSettings()
	h.waitUntil(t, "读到主机", func(s appstate.Snapshot) bool { return s.Standby.Status != nil })
	tt.Frame()
	for _, text := range []string{"主机", "这台没在跑，mac-a 连不上", "改由这台当主机，mac-a 变成备用机。", "这台存着 mac-a 的数据，截至 2026-11-03 15:00:01 WIB"} {
		if !tt.HasText(text) {
			t.Errorf("没有「%s」：%q", text, tt.Texts())
		}
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "main-mac-standby.png"))
	}
	var asked []string
	h.a.ask = func(title, message, detail, yes string) bool {
		asked = append(asked, message, detail, yes)
		return true
	}
	scrollTo(tt, "设成主机")
	mustClick(t, tt, "设成主机")
	h.waitUntil(t, "切完", func(s appstate.Snapshot) bool { return !s.Standby.Switching && s.Standby.Status.ThisRuns })
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "main-mac-done.png"))
	}
	for _, text := range []string{"mac-b（这台）", "这台是主机；mac-a 连不上，现在交不过去。", "接管 heya，数据截至 2026-11-03 15:00:01 WIB\nheya 已在这台跑起来；Heya 和手机会连到这里"} {
		if !tt.HasText(text) {
			t.Errorf("切完没有「%s」：%q", text, tt.Texts())
		}
	}
	if hasLabel(tt, "设成主机") || hasLabel(tt, "把主机交给它 · mac-a") {
		t.Error("已是主机还留着「设成主机」，或 mac-a 连不上还给了「交给」")
	}
	if want := []string{"把 mac-b 设成主机？", "用 mac-a 最近一次同步过来的数据（截至 2026-11-03 15:00:01 WIB）让这台当主机。mac-a 回来后不会自己跑。", "切换"}; !reflect.DeepEqual(asked, want) {
		t.Errorf("asked %q", asked)
	}
	h.standby.mu.Lock()
	calls := append([]string(nil), h.standby.calls...)
	h.standby.mu.Unlock()
	if want := []string{"status --json", "takeover", "status --json"}; !reflect.DeepEqual(calls, want) {
		t.Fatalf("calls %v, want %v", calls, want)
	}
}

// TestMainMacWithoutScript: a Mac without heya-standby says so and offers
// nothing; without the xhz pool either, as a friend's, there is no Macs tab.
func TestMainMacWithoutScript(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.xhz.status = `{"mode":"home","host":"mac-a","port":8329,"healthy":true,"accounts":2,"syncedAt":""}`
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabDevices
	h.a.selectSettings()
	h.waitUntil(t, "读过", func(s appstate.Snapshot) bool { return s.Standby.Missing && s.XhzPool.Status != nil })
	tt.Frame()
	if tt.HasText("这台没装主机切换脚本，看不了") || hasLabel(tt, "设成主机") || !tt.HasText("我的设备") {
		t.Fatalf("%q", tt.Texts())
	}

	h.xhz.mu.Lock()
	h.xhz.status = ""
	h.xhz.mu.Unlock()
	h.a.selectSettings()
	h.waitUntil(t, "读过", func(s appstate.Snapshot) bool { return s.XhzPool.Missing })
	tt.Frame()
	if tt.HasText("Macs") || tt.HasText("这台没装主机切换脚本，看不了") || !tt.HasText("权限") {
		t.Fatalf("%q", tt.Texts())
	}
}

// TestMainMacHandOver: on the main Mac, with the other one up, the main
// Mac can be handed over from here too.
func TestMainMacHandOver(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.standby.status = `{"this":"mac-a","peer":"mac-b","main":"mac-a","thisRuns":true,"peerReachable":true,"peerRuns":false,"syncedAt":""}`
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabDevices
	h.a.selectSettings()
	h.waitUntil(t, "读到主机", func(s appstate.Snapshot) bool { return s.Standby.Status != nil })
	tt.Frame()
	if !tt.HasText("mac-a（这台）") || !hasLabel(tt, "把主机交给它 · mac-b") || tt.HasText("主机切换") || hasLabel(tt, "设成主机") {
		t.Fatalf("%q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "main-mac-primary.png"))
	}
	var asked []string
	h.a.ask = func(title, message, detail, yes string) bool { asked = append(asked, message, yes); return true }
	scrollTo(tt, "把主机交给它 · mac-b")
	mustClick(t, tt, "把主机交给它 · mac-b")
	h.waitUntil(t, "交完", func(s appstate.Snapshot) bool { return !s.Standby.Switching && s.Standby.Status.PeerRuns })
	tt.Frame()
	if !reflect.DeepEqual(asked, []string{"把主机交给 mac-b？", "交出"}) || !tt.HasText("改由这台当主机，mac-b 变成备用机。") || tt.HasText("主机切换") || !hasLabel(tt, "设成主机") ||
		!tt.HasText("主机已交给 mac-b；这台的 Heya 经隧道连过去") {
		t.Fatalf("asked %q, %q", asked, tt.Texts())
	}
	h.standby.mu.Lock()
	defer h.standby.mu.Unlock()
	if want := []string{"status --json", "handover", "status --json"}; !reflect.DeepEqual(h.standby.calls, want) {
		t.Fatalf("calls %v", h.standby.calls)
	}
}

// fakeXhzPool stands in for ~/.local/bin/xhz-pool: status answers status,
// local and remote move the pool.
type fakeXhzPool struct {
	mu     sync.Mutex
	status string
	calls  []string
}

func (f *fakeXhzPool) run(_ context.Context, args ...string) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, strings.Join(args, " "))
	switch {
	case f.status == "":
		return nil, errors.New("xhz-pool not installed")
	case args[0] == "local":
		f.status = strings.Replace(f.status, `"mode":"remote"`, `"mode":"local"`, 1)
		return []byte(`{"模式": "local", "刚拷账号": 0, "可用": true}` + "\n"), nil
	case args[0] == "remote":
		f.status = strings.Replace(f.status, `"mode":"local"`, `"mode":"remote"`, 1)
		return []byte(`{"模式": "remote", "可用": true}` + "\n"), nil
	}
	return []byte(f.status + "\n"), nil
}

// TestXhzPoolSwitch (on Settings → AI since): it says where the 小浣熊 pool runs; on
// the Mac without it, 改用这台 asks first and starts this Mac's pool, then 切回 goes back.
func TestXhzPoolSwitch(t *testing.T) {
	api := &testAPI{}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.xhz.status = `{"mode":"remote","host":"mac-a","port":8329,"healthy":false,"accounts":2,"syncedAt":"2026-11-03 04:17"}`
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	h.a.selectSettings()
	h.waitUntil(t, "读到账号池", func(s appstate.Snapshot) bool { return s.XhzPool.Status != nil })
	tt.Frame()
	mustClick(t, tt, "看Agent") // 供应商 is the AI page's first segment now
	tt.Frame()
	for _, text := range []string{"小浣熊账号池", "mac-a（经隧道）", "连不上", "2 个账号，2026-11-03 04:17 从 mac-a 拷来（每天自动拷）"} {
		if !tt.HasText(text) {
			t.Fatalf("missing %q: %q", text, tt.Texts())
		}
	}
	h.a.settingsTab = tabDevices
	tt.Frame()
	if tt.HasText("小浣熊账号池") {
		t.Fatalf("账号池还在设备页：%q", tt.Texts())
	}
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	tt.Frame()
	var asked []string
	h.a.ask = func(title, question, detail, ok string) bool { asked = append(asked, question); return true }
	scrollTo(tt, "改用这台")
	mustClick(t, tt, "改用这台")
	h.waitUntil(t, "切到这台", func(s appstate.Snapshot) bool { return !s.XhzPool.Switching && s.XhzPool.Status.Mode == "local" })
	tt.Frame()
	if !tt.HasText("这台（临时）") || len(asked) != 1 {
		t.Fatalf("after local: asked %v, %q", asked, tt.Texts())
	}
	scrollTo(tt, "切回 mac-a")
	mustClick(t, tt, "切回 mac-a")
	h.waitUntil(t, "切回", func(s appstate.Snapshot) bool { return !s.XhzPool.Switching && s.XhzPool.Status.Mode == "remote" })
	if got := strings.Join(h.xhz.calls, ","); !strings.Contains(got, "local") || !strings.Contains(got, "remote") {
		t.Fatalf("calls %s", got)
	}
}

// TestXhzPoolHomeHasNoSwitch: on the Mac the pool lives on there is nothing to switch.
func TestXhzPoolHomeHasNoSwitch(t *testing.T) {
	api := &testAPI{}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.xhz.status = `{"mode":"home","host":"mac-a","port":8329,"healthy":true,"accounts":2,"syncedAt":""}`
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	h.a.selectSettings()
	h.waitUntil(t, "读到账号池", func(s appstate.Snapshot) bool { return s.XhzPool.Status != nil })
	tt.Frame()
	mustClick(t, tt, "看Agent") // 供应商 is the AI page's first segment now
	tt.Frame()
	if !tt.HasText("这台（常驻）") || tt.HasText("改用这台") {
		t.Fatalf("home Mac: %q", tt.Texts())
	}
}

// TestConnAdvancedFolded: 设备 → 这台的连接 keeps 地址 and 指纹 under a
// folded 高级; one click shows them, another hides them again.
func TestConnAdvancedFolded(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabDevices
	h.a.selectSettings()
	tt.Frame()
	if !tt.HasText("这台的连接") || !tt.HasText("这台的连接的菜单") || tt.HasText("http://127.0.0.1:8790") || hasLabel(tt, "地址") {
		t.Fatalf("folded: %q", tt.Texts())
	}
	scrollTo(tt, "高级")
	mustClick(t, tt, "高级")
	tt.Frame()
	if !tt.HasText("http://127.0.0.1:8790") || !hasLabel(tt, "地址") {
		t.Fatalf("unfolded: %q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "devices-advanced.png"))
	}
	mustClick(t, tt, "高级")
	tt.Frame()
	if tt.HasText("http://127.0.0.1:8790") {
		t.Fatalf("folded again: %q", tt.Texts())
	}
}

// TestXhzPoolUnderItsSource: the 小浣熊 pool sits at the foot of
// the tool that has the xhz seat, not at the list's foot.
func TestXhzPoolUnderItsSource(t *testing.T) {
	api := divisionFixture()
	free := "free"
	ais := api.teamData().ais
	ais.Sources = append(ais.Sources[:1], append([]heyaapi.AISource{{ID: "tool:xhz", Label: "小浣熊", Kind: "tool", Vendor: "小浣熊",
		Models: []heyaapi.AIModel{{Seat: "xhz", Label: "小浣熊 AI", Cost: &free, State: "idle"}}}}, ais.Sources[1:]...)...)
	fillAgentsFromLegacy(api)
	h := readyTeam(t, api)
	h.xhz.mu.Lock()
	h.xhz.status = `{"mode":"remote","host":"mac-a","port":8329,"healthy":true,"accounts":2,"syncedAt":"2026-11-11 04:17"}`
	h.xhz.mu.Unlock()
	h.a.state.RefreshXhzPool(context.Background())
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	tt := ui.NewTester(h.a.settingsView, 1040, 2400)
	tt.Frame()
	if hasLabel(tt, "小浣熊账号池") {
		t.Fatalf("账号池不该在列表末尾：%q", tt.Texts())
	}
	openAgentTool(t, h.a, tt, "小浣熊")
	texts := tt.Texts()
	at := func(text string) int { return slices.Index(texts, text) }
	if at("打开 小浣熊 AI 的操作") < 0 || at("小浣熊 AI") <= at("打开 小浣熊 AI 的操作") || at("小浣熊账号池") <= at("开关 小浣熊 AI") || at("开关 小浣熊 AI") <= at("小浣熊 AI") {
		t.Fatalf("order: %q", texts)
	}
	openAgentTool(t, h.a, tt, "示例工具")
	if hasLabel(tt, "小浣熊账号池") {
		t.Fatalf("账号池出现在别的工具里：%q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
		saveShot(t, tt, filepath.Join(dir, "ais-xhz-pool.png"))
	}
}
