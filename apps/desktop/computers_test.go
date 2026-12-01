package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
)

func (a *testAPI) Computers(context.Context) (heyaapi.Computers, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.computerReads++
	if a.computers == nil {
		return heyaapi.Computers{}, &heyaapi.Error{Status: 404, Code: "not-found"}
	}
	return *a.computers, nil
}

func (a *testAPI) reads() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.computerReads
}

// sampleComputers is one of each: read and well, the three errors, the old
// way (SSH) and not used.
func sampleComputers() *heyaapi.Computers {
	yes, no := json.RawMessage("true"), json.RawMessage(`"unknown"`)
	one, noCap := 1, 1000
	return &heyaapi.Computers{Computers: []heyaapi.Computer{
		{ID: "d_1", Name: "mac-a", Mode: "peer", LastOk: at(0), Reading: &heyaapi.ComputerReading{ReceivedAt: at(0), Status: heyaapi.ComputerStatus{
			Cores: 16, CPUIdle: 0.92, MemFreeMiB: 40000, MemTotalMiB: 65536, MemPressure: 1, Capacity: &noCap, Running: 1,
			Agents: []heyaapi.ComputerAgent{{Kind: "claude", Ready: yes}, {Kind: "codex", Ready: yes}}}}},
		{ID: "d_2", Name: "mac-b", Mode: "peer", Error: "unreachable"},
		{ID: "d_3", Name: "mac-c", Mode: "peer", Error: "no-support"},
		{ID: "d_4", Name: "mac-d", Mode: "peer", Error: "key-changed"},
		{ID: "d_5", Name: "mac-e", Mode: "ssh"},
		{ID: "d_6", Name: "mac-f", Mode: "off"},
		{ID: "d_7", Name: "mac-g", Mode: "peer", Reading: &heyaapi.ComputerReading{Status: heyaapi.ComputerStatus{CPUIdle: 0.5, Capacity: &one,
			Agents: []heyaapi.ComputerAgent{{Kind: "claude", Ready: json.RawMessage("false")}, {Kind: "codex", Ready: no}}}}},
	}}
}

// 别的电脑: Settings → 设备 lists each other computer with a line of
// how it is; the errors and the modes in plain words.
func TestOtherComputersSection(t *testing.T) {
	api := &testAPI{computers: sampleComputers()}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.settingsTab = tabDevices
	h.a.selectSettings()
	tt := ui.NewTester(h.a.settingsView, 1040, 1500)
	tt.Frame()
	tt.Frame()
	for _, want := range []string{"别的电脑", "mac-a", "空闲 92% · 1 个在跑 · Claude ✓ Codex ✓", "连不上", "对方 Heya 版本太旧",
		"对方的密钥变了，需要确认", "用旧的方式连接（SSH）", "不用", "空闲 50% · 0/1 在跑 · Claude ✗ Codex ?"} {
		mustLabel(t, tt, want)
	}
	// In the order of the page: after my devices, before this connection.
	texts := tt.Texts()
	if !(slices.Index(texts, "我的设备") < slices.Index(texts, "别的电脑") && slices.Index(texts, "别的电脑") < slices.Index(texts, "这台的连接")) {
		t.Fatalf("not between 我的设备 and 这台的连接: %q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "devices-computers.png"))
	}
	showLanguage(t, tt, "en")
	for _, want := range []string{"Other computers", "92% idle · 1 running · Claude ✓ Codex ✓", "Can't reach it", "Heya there is too old",
		"Its key changed; needs your confirmation", "Connected the old way (SSH)", "Not used"} {
		mustLabel(t, tt, want)
	}
}

// No other computer, or a heya from before  (404): no section at all.
func TestOtherComputersNone(t *testing.T) {
	for _, list := range []*heyaapi.Computers{nil, {}} {
		api := &testAPI{computers: list}
		h := newTestApp(t, api, true)
		h.waitReady(t)
		tt := ui.NewTester(func(c *ui.Context) { h.a.devicesTab(c, h.a.state.Snapshot()) }, 900, 1800)
		tt.Frame()
		tt.Frame()
		if api.reads() == 0 {
			t.Fatal("the tab did not read the list")
		}
		if tt.HasText("别的电脑") {
			t.Fatalf("an empty list shows the section: %q", tt.Texts())
		}
	}
}

// The list is read when the tab is drawn and again about every 15 seconds
// while it stays drawn; not in between.
func TestOtherComputersRefresh(t *testing.T) {
	api := &testAPI{computers: &heyaapi.Computers{}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	now := testNow
	h.a.now = func() time.Time { return now }
	tt := ui.NewTester(func(c *ui.Context) { h.a.devicesTab(c, h.a.state.Snapshot()) }, 900, 1800)
	tt.Frame()
	tt.Frame()
	if n := api.reads(); n != 1 {
		t.Fatalf("reads on first draw: %d", n)
	}
	api.mu.Lock()
	api.computers = sampleComputers()
	api.mu.Unlock()
	now = now.Add(10 * time.Second)
	tt.Frame()
	if n := api.reads(); n != 1 || tt.HasText("别的电脑") {
		t.Fatalf("read again before 15 s: %d", n)
	}
	now = now.Add(6 * time.Second)
	tt.Frame()
	tt.Frame()
	if n := api.reads(); n != 2 || !tt.HasText("别的电脑") {
		t.Fatalf("not read again after 15 s: %d %q", n, tt.Texts())
	}
}

// A task moved to another computer says where it runs on its row and at the
// top of its page; quiet there, keep the location and add a disconnected mark.
// The list's quiet wins over the detail's. The banner is once per computer.
func TestTaskOnAnotherComputer(t *testing.T) {
	moved := heyaapi.Task{ID: 7, Title: "搬走的任务", Status: "running", Dir: "tasks", CreatedAt: at(-3), Computer: &heyaapi.TaskComputer{Name: "mac-a"}}
	quiet := heyaapi.Task{ID: 8, Title: "失联的任务", Status: "running", Dir: "heya", CreatedAt: at(-4), Computer: &heyaapi.TaskComputer{Name: "mac-b", Quiet: true}}
	here := heyaapi.Task{ID: 6, Title: "本机的任务", Status: "running", Dir: "heya", CreatedAt: at(-5)}
	alsoQuiet := heyaapi.Task{ID: 9, Title: "同台的另一单", Status: "running", Dir: "heya", CreatedAt: at(-4), Computer: quiet.Computer}
	closed := heyaapi.Task{ID: 10, Title: "关掉的任务", Status: "closed", CreatedAt: at(-5), Computer: &heyaapi.TaskComputer{Name: "mac-c", Quiet: true}}
	detail := quiet
	detail.Computer = &heyaapi.TaskComputer{Name: "mac-b"}
	api := &testAPI{tasks: []heyaapi.Task{moved, quiet, here, alsoQuiet, closed}, task: heyaapi.TaskDetail{Task: detail}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := ui.NewTester(h.a.mainView, 1120, 900)
	tt.Frame()
	mustLabel(t, tt, "在 mac-a 上跑")
	mustLabel(t, tt, "在 mac-b 上跑")
	mustLabel(t, tt, "连不上")
	mustLabel(t, tt, "mac-b 暂时连不上，这边先看不到它那边任务的进展，连上后自动更新")
	joined := strings.Join(tt.Texts(), "\n")
	if strings.Count(joined, "上跑") != 3 || strings.Contains(joined, "可能失联") {
		t.Fatalf("the task here is marked too: %q", tt.Texts())
	}
	if strings.Count(joined, "mac-b 暂时连不上") != 1 || strings.Contains(joined, "mac-a 暂时连不上") || strings.Contains(joined, "mac-c 暂时连不上") {
		t.Fatalf("banner must count only active quiet computers once: %q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-computer-rows.png"))
	}
	h.a.selectTask(8)
	h.a.state.OpenTask(context.Background(), 8)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); strings.Count(strings.Join(tt.Texts(), "\n"), "在 mac-b 上跑") < 3 && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if n := strings.Count(strings.Join(tt.Texts(), "\n"), "在 mac-b 上跑"); n != 3 {
		t.Fatalf("the page's top does not say it (row and header): %d %q", n, tt.Texts())
	}
	if countLabel(tt, "连不上") != 4 || strings.Contains(strings.Join(tt.Texts(), "\n"), "可能失联") {
		t.Fatalf("expected marks on two rows, the header and the banner: %q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-computer-page.png"))
	}
	showLanguage(t, tt, "en")
	mustLabel(t, tt, "Running on mac-a")
	mustLabel(t, tt, "Running on mac-b")
	mustLabel(t, tt, "Not connected")
	if !strings.Contains(strings.Join(tt.Texts(), "\n"), "Can't reach mac-b") {
		t.Fatalf("missing English banner: %q", tt.Texts())
	}
}

func TestQuietComputerBannerAfterFiveMinutes(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	now := testNow
	h.a.now = func() time.Time { return now }
	computer := &heyaapi.TaskComputer{Name: "mac-b", Quiet: true, QuietSince: now.Add(-8 * time.Minute).UnixMilli()}
	tasks := []heyaapi.Task{{ID: 8, Status: "running", Computer: computer}}
	tt := ui.NewTester(func(c *ui.Context) { h.a.quietComputerBanners(c, tasks) }, 320, 200)
	tt.Frame()
	mustLabel(t, tt, "mac-b 已经 8 分 连不上了，看看那台电脑是不是开着、联着网")
	showLanguage(t, tt, "en")
	mustLabel(t, tt, "mac-b has been unreachable for 8 min. Check that it's on and online.")
	showLanguage(t, tt, "zh-Hans")

	computer.QuietSince = now.Add(-5*time.Minute + time.Millisecond).UnixMilli()
	if quietComputerLong(computer, now) {
		t.Fatal("warning starts before five minutes")
	}
	tt.Frame()
	mustLabel(t, tt, "mac-b 暂时连不上（4 分），这边先看不到它那边任务的进展，连上后自动更新")
	now = now.Add(time.Millisecond)
	tt.Advance(time.Millisecond)
	tt.Frame()
	if !quietComputerLong(computer, now) {
		t.Fatal("warning missing at five minutes")
	}
	mustLabel(t, tt, "mac-b 已经 5 分 连不上了，看看那台电脑是不是开着、联着网")
	now = now.Add(time.Minute)
	tt.Advance(time.Minute)
	tt.Frame()
	mustLabel(t, tt, "mac-b 已经 6 分 连不上了，看看那台电脑是不是开着、联着网")

	computer.QuietSince = 0
	if quietComputerLong(computer, now) {
		t.Fatal("unknown last contact must not imply a long outage")
	}
	tt.Frame()
	mustLabel(t, tt, "mac-b 暂时连不上，这边先看不到它那边任务的进展，连上后自动更新")
	computer.Quiet = false
	tt.Frame()
	if strings.Contains(strings.Join(tt.Texts(), "\n"), "mac-b") {
		t.Fatal("reconnected computer still has a banner")
	}
}
