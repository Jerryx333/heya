package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// scaleFixture is heya as 老板's Mac has it (11-21), in /app/ais's shape:
// sources one per catalog entry with a seat per effort (「Agent · 账号 · 模型」),
// and accounts one per 号 — the Claude login named by three entries, ChatGPT's
// credential named twice beside two more entries on the same login, another
// Codex home, an API key on credits. heya's accounts say each model once.
func scaleFixture() *testAPI {
	api := &testAPI{}
	resets := time.Now().Add(50 * time.Hour).UnixMilli()
	week := []heyaapi.QuotaWindow{{Window: "week", Used: 8, ResetsAt: &resets}}
	no, yes := false, true
	items := func(labels ...string) []heyaapi.AIAccountItem {
		var out []heyaapi.AIAccountItem
		for _, label := range labels {
			out = append(out, heyaapi.AIAccountItem{ID: strings.ToLower(label), Label: label})
		}
		return out
	}
	claude, codex := []heyaapi.AIAccountItem{{ID: "claude-code", Label: "Claude Code"}}, []heyaapi.AIAccountItem{{ID: "codex", Label: "Codex"}}
	ais := &heyaapi.AIs{Accounts: []heyaapi.AIAccount{
		{ID: "claude-code/claude-93cd71a3", Label: "Claude 订阅", Billing: "subscription", Credential: "claude", Agents: claude,
			Entries: []string{"claude-code/claude-93cd71a3", "claude-code/claude", "claude-code/claude-30c3d2e8"}, Quota: week, Models: items("Fable 5.2", "Opus 5.5", "Sonnet 5.5", "Haiku 5.5")},
		{ID: "claude-code/claude-api", Label: "Claude · Opus 5.5", Billing: "metered", Agents: claude, Entries: []string{"claude-code/claude-api"}, Models: items("Opus 5.5")},
		{ID: "codex/chatgpt", Label: "ChatGPT 订阅", Billing: "subscription", Credential: "chatgpt", Agents: codex, SignedIn: &yes,
			Entries: []string{"codex/chatgpt", "codex/chatgpt-e9bffd83", "codex/chatgpt-bb0d6e1f", "codex/chatgpt-73ab64cd"},
			Models:  items("GPT-6-Astra", "GPT-6.1-Sol", "GPT-6-Sol", "GPT-6-Luna", "GPT-6-Mini", "GPT-6-Nano")},
		{ID: "codex/work", Label: "公司 ChatGPT", Billing: "subscription", Credential: "work", Agents: codex, SignedIn: &no, Entries: []string{"codex/work"}, Models: items("GPT-6-Sol")},
	}}
	page := heyaapi.AgentsPage{Rev: "0123456789abcdef", Labels: map[string]string{}}
	for _, agent := range []struct {
		id, label string
		accounts  [][2]string
	}{
		{"claude-code", "Claude Code", [][2]string{{"claude", "Claude"}, {"claude-api", "Claude · Opus 5.5"}, {"claude-93cd71a3", "Claude 订阅"}, {"claude-30c3d2e8", "Claude · Opus"}}},
		{"codex", "Codex", [][2]string{{"chatgpt", "ChatGPT 订阅"}, {"chatgpt-bb0d6e1f", "Codex · astra"}, {"chatgpt-e9bffd83", "ChatGPT 订阅"}, {"chatgpt-73ab64cd", "Codex · sol 本机对照"}, {"work", "公司 ChatGPT"}}},
	} {
		row := heyaapi.AgentRow{ID: agent.id, Label: agent.label, On: true}
		for _, account := range agent.accounts {
			id := agent.id + "/" + account[0]
			row.Accounts = append(row.Accounts, heyaapi.AgentAccount{ID: account[0], Label: account[1], On: true, Cost: "subscription"})
			source := heyaapi.AISource{ID: id, Label: agent.label + " · " + account[1], Kind: "account", Vendor: agent.id, Billing: "subscription"}
			for _, model := range []string{"opus", "Opus 5.5", "Sonnet 5.5"} {
				for _, effort := range []string{"low", "medium", "high", "xhigh", "max"} {
					source.Models = append(source.Models, heyaapi.AIModel{Seat: id + ":" + model + "@" + effort, Source: id, Label: source.Label + " · " + model, State: "idle"})
				}
			}
			ais.Sources = append(ais.Sources, source)
		}
		page.Agents = append(page.Agents, row)
	}
	api.teamData().ais = ais
	d := api.agentsData()
	d.getErr = nil
	d.page = page
	// API provider's providers and the API keys not moved into it (/api/ai/providers): drawn beside the 号s as ever.
	p := api.providersData()
	_ = json.Unmarshal([]byte(`{"providers":[
		{"id":"mistral","name":"Mistral","keyMasked":"sk-••••0001","agentsAvailable":["codex"],"bound":[]},
		{"id":"kimi","name":"Kimi","keyMasked":"sk-••••0002","agentsAvailable":["claude"],"bound":[]}],
		"legacy":[{"account":"deepseek","label":"DeepSeek 官方","agent":"claude","kind":"api","legacy":true},
		{"account":"anthropic-api","label":"Claude 官方 API","agent":"claude","kind":"api","legacy":true},
		{"account":"claude-direct","label":"官方额度","agent":"native-api","kind":"native-api","legacy":true}]}`), &p.list)
	return api
}

// The list draws heya's 号s, one row each, as heya names them: a subscription's
// models at most four then 等 N 个, on one line; an API key's 号 is not a
// subscription; a 号 without quota (Codex's relay cache is no account's)
// shows none and is not 额度用完. Its switch pauses every entry; its details
// are the first entry's.
func TestAIProvidersAtRealScale(t *testing.T) {
	for _, width := range []int{1280, 800} {
		api := scaleFixture()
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
			ui.Column(c).Fill().Children(func() { h.a.aiTab(c, h.a.state.Snapshot(), float32(width)) })
		}, width, 1000)
		rows := 0
		for _, text := range tt.Texts() {
			if strings.HasPrefix(text, "详情 ") {
				rows++
			}
			if strings.Contains(text, "Claude · Opus") || strings.Contains(text, "Codex ·") || text == "Claude" {
				t.Fatalf("%d: an entry of a 号, or an API key, has its own row: %q", width, text)
			}
		}
		// Three subscription 号s, two API provider providers, three older API keys.
		if rows != 8 {
			t.Fatalf("%d: 3 subscriptions + 2 API provider + 3 older keys = 8 rows: %q", width, tt.Texts())
		}
		for _, name := range []string{"Mistral", "Kimi", "DeepSeek 官方", "Claude 官方 API", "官方额度"} {
			mustLabel(t, tt, "详情 "+name)
		}
		for _, line := range []string{"Fable 5.2、Opus 5.5、Sonnet 5.5、Haiku 5.5", "已登录 · GPT-6-Astra、GPT-6.1-Sol、GPT-6-Sol、GPT-6-Luna 等 6 个"} {
			mustLabel(t, tt, line)
			if r := mustFind(t, tt, line); r.H > 22 {
				t.Fatalf("%d: %q should stay on one line: %v", width, line, r)
			}
		}
		mustLabel(t, tt, "没登录：在终端里重新登录")
		used := 0
		for _, text := range tt.Texts() {
			if strings.HasPrefix(text, "本周已用 ") {
				used++
			}
		}
		if used != 1 || !tt.HasText("本周已用 8%") || tt.HasText("额度用完") {
			t.Fatalf("%d: only Claude's week: %q", width, tt.Texts())
		}
		if width == 800 {
			continue
		}
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			h.a.settingsTab = tabAIs
			shot := ui.NewTester(h.a.settingsView, 1280, 640)
			shot.Frame()
			if err := os.MkdirAll(dir, 0755); err != nil {
				t.Fatal(err)
			}
			saveShot(t, shot, filepath.Join(dir, "ai-providers-scale-light.png"))
		}
		mustClick(t, tt, "启用 ChatGPT 订阅")
		d := api.agentsData()
		waitFor(t, func() bool {
			d.mu.Lock()
			defer d.mu.Unlock()
			return len(d.bodies) == 1
		})
		d.mu.Lock()
		var targets []string
		for _, pause := range d.bodies[0].Pauses {
			if !pause.Paused {
				t.Fatalf("switching off pauses: %+v", pause)
			}
			targets = append(targets, pause.Target)
		}
		d.mu.Unlock()
		if strings.Join(targets, " ") != "account:codex/chatgpt account:codex/chatgpt-e9bffd83 account:codex/chatgpt-bb0d6e1f account:codex/chatgpt-73ab64cd" {
			t.Fatalf("the switch pauses every entry of the 号: %q", targets)
		}
		tt.Frame()
		mustClick(t, tt, "详情 Claude 订阅")
		if !h.a.aiDetail.sub || h.a.aiDetail.id != "claude-code/claude-93cd71a3" {
			t.Fatalf("details open the 号's first entry: %+v", h.a.aiDetail)
		}
	}
}

// An older heya without accounts: its subscription sources by name, no
// model names made up from seat labels.
func TestAIProvidersWithoutAccounts(t *testing.T) {
	api := scaleFixture()
	api.teamData().ais.Accounts = nil
	api.teamData().oldHeya = true
	h := newTestApp(t, api, true)
	h.waitReady(t)
	ctx := context.Background()
	h.a.state.RefreshTeam(ctx)
	h.a.state.RefreshAgents(ctx)
	h.a.aiManaging = true
	tt := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		ui.Column(c).Fill().Children(func() { h.a.aiTab(c, h.a.state.Snapshot(), 1280) })
	}, 1280, 1400)
	mustLabel(t, tt, "Claude Code · Claude 订阅")
	for _, text := range tt.Texts() {
		if strings.Contains(text, "Sonnet 5.5") {
			t.Fatalf("no models from seat labels: %q", text)
		}
	}
}
