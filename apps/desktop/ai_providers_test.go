package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// The fake heya's API provider answers (GET /api/ai/providers) and
// the providers it was asked to turn on and off.
type fakeProviders struct {
	migrationError error
	syncRetry      func() error
	mu             sync.Mutex
	list           heyaapi.AIProviders
	reads          int
	calls          []string
	inUse          map[string]string // provider id → heya's message when it is in use
}

var providersOf sync.Map // *testAPI -> *fakeProviders

func (f *testAPI) providersData() *fakeProviders {
	v, _ := providersOf.LoadOrStore(f, &fakeProviders{})
	return v.(*fakeProviders)
}
func (f *testAPI) AIProviders(context.Context) (heyaapi.AIProviders, error) {
	d := f.providersData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.reads++
	var out heyaapi.AIProviders
	b, _ := json.Marshal(struct {
		Providers []heyaapi.AIProvider        `json:"providers"`
		Migration heyaapi.ProviderMigration   `json:"migration"`
		Sync      heyaapi.ProviderSync        `json:"sync"`
		Elsewhere []heyaapi.ProviderElsewhere `json:"elsewhere"`
		Legacy    []heyaapi.AILegacyProvider  `json:"legacy"`
	}{d.list.Providers, d.list.Migration, d.list.Sync, d.list.Elsewhere, d.list.Legacy})
	_ = json.Unmarshal(b, &out)
	out.Unreadable = d.list.Unreadable
	if out.Unreadable {
		out.Providers = nil
	}
	return out, nil
}
func (f *testAPI) SetAIProviderDisabled(_ context.Context, id string, disabled bool) error {
	d := f.providersData()
	d.mu.Lock()
	defer d.mu.Unlock()
	action := "enable"
	if disabled {
		action = "disable"
	}
	d.calls = append(d.calls, action+":"+id)
	if message, ok := d.inUse[id]; ok && disabled {
		return &heyaapi.AccountError{Code: "in-use", Message: message}
	}
	for i := range d.list.Providers {
		if d.list.Providers[i].ID == id {
			for j := range d.list.Providers[i].Bound {
				d.list.Providers[i].Bound[j].Disabled = disabled
			}
		}
	}
	return nil
}

// fakeKey is a key in the clear that heya never sends; the fixture slips it
// into the answer as an extra field, and no screen may show it.
const fakeKey = "sk-live-NEVER-SHOWN-123456"

// providersFixture is the Agent fixture plus: its subscription paired with
// the Agent page's account (week 28%), a Claude subscription with only a
// 5-hour window, a ChatGPT one signed out, two API provider providers (Kimi off)
// and an API-key account from before magpie.
func providersFixture(t *testing.T) *testAPI {
	t.Helper()
	api := agentsFixture()
	no := false
	resets := time.Now().Add(26 * time.Hour).UnixMilli()
	td := api.teamData()
	td.mu.Lock()
	td.ais.Sources[0].ID = "codex/sub"
	td.ais.Sources = append(td.ais.Sources,
		heyaapi.AISource{ID: "claude/default", Label: "Claude 订阅", Kind: "account", Vendor: "claude", Quota: []heyaapi.QuotaWindow{{Window: "5h", Used: 40, ResetsAt: &resets}}},
		heyaapi.AISource{ID: "chatgpt/main", Label: "ChatGPT 订阅", Kind: "account", Vendor: "chatgpt"},
	)
	td.mu.Unlock()
	d := api.agentsData()
	d.mu.Lock()
	d.page.Agents = append(d.page.Agents, heyaapi.AgentRow{ID: "chatgpt", Label: "Codex", On: true, SignedIn: &no,
		Accounts: []heyaapi.AgentAccount{{ID: "main", Label: "ChatGPT 订阅", On: true, Cost: "subscription"}}})
	d.mu.Unlock()
	answer := `{"providers":[
		{"id":"deepseek","name":"DeepSeek","keyMasked":"sk-••••3f9a","key":"` + fakeKey + `","agentsAvailable":["claude","codex"],"bound":[{"agent":"claude","account":"ds-claude","disabled":false,"inUse":false}]},
		{"id":"kimi","name":"Kimi","keyMasked":"sk-••••77aa","apiKey":"` + fakeKey + `","agentsAvailable":["claude"],"bound":[{"agent":"claude","account":"kimi-claude","disabled":true,"inUse":false}]}],
		"legacy":[{"account":"relay","label":"老中转","agent":"codex","kind":"api","legacy":true}]}`
	p := api.providersData()
	if err := json.Unmarshal([]byte(answer), &p.list); err != nil {
		t.Fatal(err)
	}
	return api
}

// readyProviders draws Settings → AI on 供应商 with everything read.
func readyProviders(t *testing.T, api *testAPI) (*testApp, *ui.Tester) {
	t.Helper()
	h := newTestApp(t, api, true)
	h.waitReady(t)
	ctx := context.Background()
	h.a.state.RefreshTeam(ctx)
	h.a.state.RefreshAgents(ctx)
	h.a.state.RefreshAccounts(ctx)
	h.a.state.RefreshProviders(ctx)
	h.a.aiManaging = true
	tt := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		ui.Column(c).Fill().Children(func() { h.a.aiTab(c, h.a.state.Snapshot(), 1280) })
	}, 1280, 1400)
	return h, tt
}

func noFakeKey(t *testing.T, tt *ui.Tester) {
	t.Helper()
	for _, text := range tt.Texts() {
		if strings.Contains(text, fakeKey) || strings.Contains(text, "NEVER-SHOWN") {
			t.Fatalf("a key in the clear is on screen: %q", text)
		}
	}
}

// Subscriptions, then API provider's providers, then the older API keys, in heya's
// order; a week window says 本周已用 N%, a row without one only its reset.
func TestAIProvidersListKindsAndOrder(t *testing.T) {
	_, tt := readyProviders(t, providersFixture(t))
	names := []string{"示例订阅", "Claude 订阅", "ChatGPT 订阅", "DeepSeek", "Kimi", "老中转"}
	var last ui.Rect
	for i, name := range names {
		r := mustFind(t, tt, name)
		if i > 0 && r.Y <= last.Y {
			t.Fatalf("%s should be under %s: %v %v", name, names[i-1], r, last)
		}
		last = r
	}
	mustLabel(t, tt, "供应商")
	mustLabel(t, tt, "额度")
	mustLabel(t, tt, "＋ 添加供应商")
	mustLabel(t, tt, "本周已用 28%")
	// 已登录 when heya says the subscription is signed in (第 2 屏), with its models.
	mustLabel(t, tt, "已登录 · 订阅 AI")
	mustLabel(t, tt, "sk-••••3f9a · 能给 Claude Code、Codex 用")
	mustLabel(t, tt, "旧的 API 密钥 · 给 Codex 用")
	mustLabel(t, tt, "没登录：在终端里重新登录")
	// Claude has only a 5-hour window: its reset time, no percentage.
	claude := mustFind(t, tt, "Claude 订阅")
	used := 0
	for _, text := range tt.Texts() {
		if strings.Contains(text, "已用") {
			used++
		}
	}
	if used != 1 || tt.HasText("5 小时已用 40%") {
		t.Fatalf("only the week window says how much is used: %q", tt.Texts())
	}
	reset := ""
	for _, text := range tt.Texts() {
		if strings.HasSuffix(text, " 重置") {
			reset = text
		}
	}
	if r := mustFind(t, tt, reset); reset == "" || r.Y < claude.Y-8 || r.Y > claude.Y+48 {
		t.Fatalf("Claude's row should say when it resets: %q %v %v", reset, r, claude)
	}
	// No balance in the list.
	if tt.HasText("余额") || tt.HasText("额度 / 余额") {
		t.Fatal("the list shows no balance")
	}
	for _, name := range names {
		mustLabel(t, tt, "启用 "+name)
		mustLabel(t, tt, "详情 "+name)
	}
	// No API provider status card under the list.
	if tt.HasText("已安装 · 正常") || tt.HasText("0.1.4") {
		t.Fatal("the list has no API provider status card")
	}
	noFakeKey(t, tt)
}

// A switch that cannot be used says why on its row, the reason
// the code greys it for: a subscription with no account on the Agent page,
// an older key found neither there nor in the account list, a row whose
// Agent is off. A row whose switch works says nothing of the kind.
func TestAIProvidersLockedSwitchSaysWhy(t *testing.T) {
	_, tt := readyProviders(t, providersFixture(t))
	claude, relay := mustFind(t, tt, "Claude 订阅"), mustFind(t, tt, "老中转")
	why := mustFind(t, tt, "Agent 页里对不上这个账号，这里开关不了")
	if why.Y < claude.Y || why.Y > claude.Y+60 {
		t.Fatalf("Claude's row should say why its switch is grey: %v %v", why, claude)
	}
	why = mustFind(t, tt, "Agent 页和账号列表里都找不到它，这里开关不了")
	if why.Y < relay.Y || why.Y > relay.Y+60 {
		t.Fatalf("老中转's row should say why its switch is grey: %v %v", why, relay)
	}
	for _, text := range tt.Texts() {
		if strings.Contains(text, "整个关着") {
			t.Fatalf("no Agent is off: %q", text)
		}
	}

	api := providersFixture(t)
	d := api.agentsData()
	d.mu.Lock()
	d.page.Agents[0].On = false
	d.mu.Unlock()
	_, tt = readyProviders(t, api)
	sub := mustFind(t, tt, "示例订阅")
	why = mustFind(t, tt, "示例工具 整个关着，在 Agent 页「未启用」里打开")
	if why.Y < sub.Y || why.Y > sub.Y+60 {
		t.Fatalf("示例订阅's row should say its Agent is off: %v %v", why, sub)
	}
	// Kimi's own 随时可以打开 is the only one: 示例订阅 cannot be turned on here.
	if off := mustFind(t, tt, "已停用 · Heya 暂时不用它，随时可以打开"); off.Y < mustFind(t, tt, "Kimi").Y {
		t.Fatalf("示例订阅 should not say 随时可以打开: %q", tt.Texts())
	}
	mustLabel(t, tt, "已停用")
	// 去打开 lands on the Agent page with 未启用 unfolded, the tool's row there to turn on (老板  找了两回).
	mustClick(t, tt, "到 Agent 页打开示例订阅所属的 Agent")
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "详情 示例工具")
}

// A provider turned off stays where it is, greyed, saying so; its switch
// sends disable and the list is read again. One in use says heya's reason on
// its row.
func TestAIProvidersSwitchAndOffInPlace(t *testing.T) {
	api := providersFixture(t)
	h, tt := readyProviders(t, api)
	deepseek, kimi, relay := mustFind(t, tt, "DeepSeek"), mustFind(t, tt, "Kimi"), mustFind(t, tt, "老中转")
	if !(deepseek.Y < kimi.Y && kimi.Y < relay.Y) {
		t.Fatal("Kimi left its place")
	}
	off := mustFind(t, tt, "已停用 · Heya 暂时不用它，随时可以打开")
	if off.Y < kimi.Y || off.Y > relay.Y {
		t.Fatalf("the off line should be Kimi's: %v %v", off, kimi)
	}
	p := api.providersData()
	p.mu.Lock()
	reads := p.reads
	p.mu.Unlock()
	mustClick(t, tt, "启用 DeepSeek")
	waitFor(t, func() bool {
		p.mu.Lock()
		defer p.mu.Unlock()
		return len(p.calls) == 1 && p.calls[0] == "disable:deepseek" && p.reads > reads
	})
	waitFor(t, func() bool { return h.a.state.ProvidersView().List.Providers[0].Bound[0].Disabled })
	tt.Frame()
	if n := strings.Count(strings.Join(tt.Texts(), "\n"), "已停用 · Heya 暂时不用它"); n != 2 {
		t.Fatalf("DeepSeek should be off too: %d %q", n, tt.Texts())
	}

	p.mu.Lock()
	p.inUse = map[string]string{"deepseek": "Claude Code 正在用它做 1 个任务，做完再停"}
	p.list.Providers[0].Bound[0].Disabled = false
	p.mu.Unlock()
	h.a.state.RefreshProviders(context.Background())
	tt.Frame()
	mustClick(t, tt, "启用 DeepSeek")
	waitFor(t, func() bool { return h.a.state.ProvidersView().Failed != "" })
	tt.Frame()
	reason := mustFind(t, tt, "Claude Code 正在用它做 1 个任务，做完再停")
	if deepseek = mustFind(t, tt, "DeepSeek"); reason.Y < deepseek.Y || reason.Y > deepseek.Y+40 {
		t.Fatalf("the reason should be on DeepSeek's row: %v %v", reason, deepseek)
	}

	// A subscription's switch is the Agent page's account pause.
	mustClick(t, tt, "启用 示例订阅")
	waitFor(t, func() bool {
		for _, agent := range h.a.state.AgentsView().Page.Agents {
			if agent.ID == "codex" {
				return !agent.Accounts[0].On
			}
		}
		return false
	})
}

// API provider's data unreadable: one line above the list; the subscriptions and
// the older API keys are drawn as ever.
func TestAIProvidersUnreadable(t *testing.T) {
	api := providersFixture(t)
	api.providersData().list.Unreadable = true
	_, tt := readyProviders(t, api)
	line := mustFind(t, tt, "读不到供应商配置，按量付费的供应商先不显示；订阅和旧的 API 密钥照常。")
	for _, name := range []string{"示例订阅", "Claude 订阅", "老中转"} {
		if r := mustFind(t, tt, name); r.Y < line.Y {
			t.Fatalf("%s should be under the line", name)
		}
	}
	if tt.HasText("DeepSeek") || tt.HasText("Kimi") {
		t.Fatal(tt.Texts())
	}
	noFakeKey(t, tt)
}

// emptyProvidersFixture has no provider of any kind; Claude Code and Codex
// are found on this Mac.
func emptyProvidersFixture() *testAPI {
	api := &testAPI{}
	api.teamData().ais = &heyaapi.AIs{}
	yes := true
	api.accounts().list.Local = []heyaapi.LocalCLI{
		{Kind: "claude", CLI: "Claude Code", Found: true, Version: "2.1.0", SignedIn: &yes, MinVersion: "2.0.0"},
		{Kind: "chatgpt", CLI: "Codex", Found: true, Version: "0.166.0", SignedIn: &yes, MinVersion: "0.165.0"},
	}
	return api
}

func TestAIProvidersEmpty(t *testing.T) {
	api := emptyProvidersFixture()
	_, tt := readyProviders(t, api)
	card, found := mustFind(t, tt, "还没有供应商"), mustFind(t, tt, "Heya 在这台电脑上发现了")
	if found.Y < card.Y {
		t.Fatal("the found list is under the card")
	}
	mustLabel(t, tt, "＋ 添加供应商")
	mustLabel(t, tt, "加入 Claude Code")
	mustLabel(t, tt, "加入 Codex")
	// No API provider status card under it, even with API provider missing.
	if tt.HasText("没找到") || tt.HasText("没有它订阅照常能用；加按量付费的供应商才要它。") {
		t.Fatal("no API provider status card under 供应商")
	}
	if tt.HasText("额度") {
		t.Fatal("no list without providers")
	}
	mustClick(t, tt, "加入 Codex")
	waitFor(t, func() bool {
		a := api.accounts()
		a.mu.Lock()
		defer a.mu.Unlock()
		return len(a.added) == 1 && a.added[0] == (heyaapi.NewAccount{Kind: "chatgpt", Local: true})
	})
}

// HEYA_SHOT=<dir>: Settings → AI on 供应商, light and dark, with providers
// (one off, one in trouble) and with none.
func TestAIProvidersShots(t *testing.T) {
	for _, shot := range []struct {
		name  string
		empty bool
		dark  bool
		width int
		tall  int
	}{
		{"list-light", false, false, 1280, 960},
		{"list-dark", false, true, 1280, 960},
		{"list-narrow-light", false, false, 800, 1100},
		{"empty-light", true, false, 1280, 800},
		{"empty-dark", true, true, 1280, 800},
	} {
		api := emptyProvidersFixture()
		if !shot.empty {
			api = providersFixture(t)
			yes := true
			api.accounts().list.Local = []heyaapi.LocalCLI{{Kind: "claude", CLI: "Claude Code", Found: true, Version: "2.1.0", SignedIn: &yes, MinVersion: "2.0.0"}}
		}
		h := newTestApp(t, api, true)
		h.waitReady(t)
		ctx := context.Background()
		h.a.state.RefreshTeam(ctx)
		h.a.state.RefreshAgents(ctx)
		h.a.state.RefreshAccounts(ctx)
		h.a.state.RefreshProviders(ctx)
		h.a.settingsTab = tabAIs
		h.a.aiManaging = true
		tt := ui.NewTester(h.a.settingsView, shot.width, shot.tall)
		tt.SetDark(shot.dark)
		tt.Frame()
		mustLabel(t, tt, "供应商")
		noFakeKey(t, tt)
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			if err := os.MkdirAll(dir, 0755); err != nil {
				t.Fatal(err)
			}
			saveShot(t, tt, filepath.Join(dir, "ai-providers-"+shot.name+".png"))
		}
	}
}
