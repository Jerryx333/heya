package main

import (
	"context"
	"errors"
	"os"
	usagepage "heya/apps/desktop/internal/pages/usage"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

// The fake heya's GET /app/usage: the answer, or fail; and how often it was read.
type fakeUsage struct {
	mu     sync.Mutex
	answer heyaapi.AppUsage
	fail   bool
	reads  int
}

var usageOf sync.Map // *testAPI -> *fakeUsage

func (f *testAPI) usageData() *fakeUsage {
	v, _ := usageOf.LoadOrStore(f, &fakeUsage{})
	return v.(*fakeUsage)
}
func (f *testAPI) Usage(context.Context) (heyaapi.AppUsage, error) {
	d := f.usageData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.reads++
	if d.fail {
		return heyaapi.AppUsage{}, errors.New("secret detail 500 at /app/usage")
	}
	return d.answer, nil
}

func usageMs(t time.Time) *int64 { ms := t.UnixMilli(); return &ms }
func usageText(s string) *string { return &s }

// usageFixture: Claude with 5 hours, the week and Opus's week; ChatGPT with
// 5 hours and the week, read yesterday; DeepSeek's balance and OpenRouter's
// unreadable one.
func usageFixture() heyaapi.AppUsage {
	reset := time.Date(2026, 10, 29, 8, 0, 0, 0, time.Local)
	return heyaapi.AppUsage{
		Accounts: []heyaapi.UsageAccount{
			{Account: "claude", Kind: "claude", Label: "Claude 订阅", Plan: "Max", At: testNow.Add(-30 * time.Minute).UnixMilli(), Windows: []heyaapi.UsageWindow{ // l10n:content 测试数据
				{Window: "week", Model: "Opus", Used: 30},
				{Window: "week", Used: 42, ResetsAt: usageMs(reset)},
				{Window: "5h", Used: 18, ResetsAt: usageMs(testNow.Add(2 * time.Hour))},
			}},
			{Account: "codex", Kind: "chatgpt", Label: "ChatGPT 订阅", At: time.Date(2026, 10, 26, 22, 10, 0, 0, time.Local).UnixMilli(), Windows: []heyaapi.UsageWindow{ // l10n:content 测试数据
				{Window: "5h", Used: 24},
				{Window: "week", Used: 36, ResetsAt: usageMs(testNow.Add(-time.Hour))},
			}},
		},
		Balances: []heyaapi.UsageBalance{
			{Provider: "deepseek", Label: "DeepSeek", Balance: usageText("¥12.34"), At: usageMs(testNow.Add(-10 * time.Minute))},
			{Provider: "openrouter", Label: "OpenRouter", Error: "unreadable"},
		},
	}
}

// readyUsage opens Settings → AI on 用量 with the fake heya answering usage.
func readyUsage(t *testing.T, usage heyaapi.AppUsage, fail bool, width, height int) (*testApp, *ui.Tester) {
	t.Helper()
	h, tt := readyAIPage(t, width, height)
	d := h.api.usageData()
	d.mu.Lock()
	d.answer, d.fail, d.reads = usage, fail, 0
	d.mu.Unlock()
	h.a.aiUsage = usagepage.New(usageHost{h.a})
	h.a.aiManaging = true
	tt.Frame()
	mustClick(t, tt, "看用量")
	tt.Frame()
	tt.Frame()
	return h, tt
}

func usageReads(h *testApp) int {
	d := h.api.usageData()
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.reads
}

// 用量 with nothing read: the heading and the empty state's sentence, read
// once on opening.
func TestAIUsageEmpty(t *testing.T) {
	h, tt := readyUsage(t, heyaapi.AppUsage{}, false, 1280, 800)
	for _, text := range []string{"额度", "订阅额度由 Heya 自己读，按读到的窗口显示；拿不到就不显示", "还没有额度数据：用 Claude Code 跑过一次任务后会出现。"} {
		mustLabel(t, tt, text)
	}
	if tt.HasText("余额") || tt.HasText("读不到用量") {
		t.Fatalf("empty: %q", tt.Texts())
	}
	if n := usageReads(h); n != 1 {
		t.Fatalf("read %d times on opening", n)
	}
	tt.Frame()
	if n := usageReads(h); n != 1 {
		t.Fatalf("polled: %d reads", n)
	}
}

// Claude's windows but its 5 hours (: no such limit, 不需要展示) and ChatGPT's two,
// each card with its read time; a balance and one that could not be read.
func TestAIUsageAccountsAndBalances(t *testing.T) {
	_, tt := readyUsage(t, usageFixture(), false, 1280, 900)
	for _, text := range []string{"Claude 订阅", "Max", "14:34 读的", "ChatGPT 订阅", "10-26 22:10 读的",
		"5 小时", "每周", "42%", "10-29 08:00 重置", "每周 · Opus", "30%", "24%", "36%",
		"余额", "DeepSeek", "¥12.34", "14:54 读的", "OpenRouter", "读不到余额"} {
		mustLabel(t, tt, text)
	}
	if tt.HasText("还没有额度数据") || tt.HasText("unreadable") || tt.HasText("18%") {
		t.Fatalf("texts: %q", tt.Texts())
	}
	// Claude: the week, then Opus's week, two to a row.
	week, opus := mustFind(t, tt, "42%"), mustFind(t, tt, "30%")
	if !(opus.Y-week.Y < 2 && week.Y-opus.Y < 2 && week.X < opus.X) {
		t.Fatalf("windows: week %v opus %v", week, opus)
	}
	// The two accounts side by side, the balances under them.
	claude, gpt, deepseek := mustFind(t, tt, "Claude 订阅"), mustFind(t, tt, "ChatGPT 订阅"), mustFind(t, tt, "DeepSeek")
	if claude.Y != gpt.Y || gpt.X <= claude.X || deepseek.Y <= opus.Y {
		t.Fatalf("cards: %v %v %v", claude, gpt, deepseek)
	}
	// Claude's week resets another day (with the date), the one reset line; ChatGPT's
	// week reset already passed: no reset line.
	n := 0
	for _, text := range tt.Texts() {
		if strings.HasSuffix(text, "重置") {
			n++
		}
	}
	if n != 1 || hasLabel(tt, "17:04 重置") {
		t.Fatalf("%d reset lines: %q", n, tt.Texts())
	}
}

// An account without a 5-hour window has no 5 小时 cell: windows are what
// heya read, not guessed from the plan.
func TestAIUsageOnlyWindowsGiven(t *testing.T) {
	usage := usageFixture()
	usage.Accounts = usage.Accounts[:1]
	usage.Accounts[0].Windows = usage.Accounts[0].Windows[:2]
	usage.Balances = nil
	_, tt := readyUsage(t, usage, false, 1280, 800)
	if tt.HasText("5 小时") || tt.HasText("余额") {
		t.Fatalf("texts: %q", tt.Texts())
	}
	mustLabel(t, tt, "每周")
	mustLabel(t, tt, "每周 · Opus")
}

// A failed read says 读不到用量, not heya's words; going back to 用量 reads again.
func TestAIUsageFailed(t *testing.T) {
	h, tt := readyUsage(t, heyaapi.AppUsage{}, true, 1280, 800)
	mustLabel(t, tt, "读不到用量")
	if tt.HasText("secret detail") || tt.HasText("还没有额度数据") {
		t.Fatalf("texts: %q", tt.Texts())
	}
	tt.Frame()
	if n := usageReads(h); n != 1 {
		t.Fatalf("a failure read again by itself: %d", n)
	}
	// 重试: read again at once, still failing here.
	mustClick(t, tt, "重试")
	tt.Frame()
	if n := usageReads(h); n != 2 {
		t.Fatalf("重试 did not read again: %d", n)
	}
	mustLabel(t, tt, "读不到用量")
	d := h.api.usageData()
	d.mu.Lock()
	d.fail, d.answer = false, usageFixture()
	d.mu.Unlock()
	mustClick(t, tt, "看供应商")
	tt.Frame()
	mustClick(t, tt, "看用量")
	tt.Frame()
	tt.Frame()
	if n := usageReads(h); n != 3 || tt.HasText("读不到用量") {
		t.Fatalf("reopened: %d reads, %q", n, tt.Texts())
	}
	mustLabel(t, tt, "Claude 订阅")
}

// The first open's balances are still being read: 正在读余额…,
// not the empty state; asked again 5 seconds later, at most twice an opening.
func TestAIUsageBalancesReading(t *testing.T) {
	now := testNow
	h, tt := readyUsage(t, heyaapi.AppUsage{BalancesReading: true}, false, 1280, 800)
	h.a.now = func() time.Time { return now }

	set := func(usage heyaapi.AppUsage) {
		d := h.api.usageData()
		d.mu.Lock()
		d.answer = usage
		d.mu.Unlock()
	}
	tt.Frame()
	mustLabel(t, tt, "余额")
	mustLabel(t, tt, "正在读余额…")
	if tt.HasText("还没有额度数据") {
		t.Fatalf("empty state while reading: %q", tt.Texts())
	}
	if n := usageReads(h); n != 1 {
		t.Fatalf("asked again before 5 seconds: %d", n)
	}
	// Still reading: asked again, then once more, then no more.
	for want := 2; want <= 4; want++ {
		now = now.Add(5 * time.Second)
		tt.Frame()
		tt.Frame()
		if n, limit := usageReads(h), min(want, 3); n != limit {
			t.Fatalf("after %d waits: %d reads, want %d", want-1, n, limit)
		}
	}
	// The retries done and still reading: said so, with 重试, which starts an opening's retries over.
	mustLabel(t, tt, "余额还没读到")
	if tt.HasText("正在读余额…") {
		t.Fatalf("正在读 for ever: %q", tt.Texts())
	}
	mustClick(t, tt, "重试")
	tt.Frame()
	if n := usageReads(h); n != 4 {
		t.Fatalf("重试 did not read again: %d", n)
	}
	mustLabel(t, tt, "正在读余额…")
	// A new opening asks again, and the balances come.
	set(usageFixture())
	mustClick(t, tt, "看供应商")
	tt.Frame()
	mustClick(t, tt, "看用量")
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "DeepSeek")
	if tt.HasText("正在读余额…") {
		t.Fatalf("still reading: %q", tt.Texts())
	}
	// Accounts there, balances read meanwhile: the accounts and the line.
	reading := usageFixture()
	reading.Balances, reading.BalancesReading = nil, true
	set(reading)
	mustClick(t, tt, "看供应商")
	tt.Frame()
	mustClick(t, tt, "看用量")
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "Claude 订阅")
	mustLabel(t, tt, "正在读余额…")
}

// Light and dark, with data: env -u GOROOT HEYA_SHOT=<dir> go test -run TestAIUsageShots.
func TestAIUsageShots(t *testing.T) {
	for _, shot := range []struct {
		name string
		dark bool
	}{{"light", false}, {"dark", true}} {
		h, _ := readyUsage(t, usageFixture(), false, 1280, 800)
		h.a.settingsTab = tabAIs
		tt := ui.NewTester(h.a.settingsView, 1280, 800)
		tt.SetDark(shot.dark)
		tt.Frame()
		mustLabel(t, tt, "每周 · Opus")
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			if err := os.MkdirAll(dir, 0755); err != nil {
				t.Fatal(err)
			}
			saveShot(t, tt, filepath.Join(dir, "ai-usage-"+shot.name+".png"))
		}
	}
}
