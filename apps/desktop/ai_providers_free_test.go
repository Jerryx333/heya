package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// The free sources already set up: 小浣熊, OpenCode, Qwen Code and
// WorkBuddy as 老板's Mac has them, each a 号 heya bills free. They show at the
// end of the list tagged 免费, their switch pauses their entries, and there is
// no details page and no way to add one.
func TestAIProvidersFreeSources(t *testing.T) {
	api := scaleFixture()
	items := func(labels ...string) []heyaapi.AIAccountItem {
		var out []heyaapi.AIAccountItem
		for _, label := range labels {
			out = append(out, heyaapi.AIAccountItem{ID: strings.ToLower(label), Label: label})
		}
		return out
	}
	free := []struct{ agent, agentLabel, account, label string }{
		{"pi", "pi", "xhz", "小浣熊"},
		{"opencode", "OpenCode", "opencode", "OpenCode Zen 免费模型"},
		{"qwen-code", "Qwen Code", "qwen", "Qwen Code"},
		{"workbuddy", "WorkBuddy", "workbuddy-cn", "workbuddy-cn"},
	}
	ais := api.teamData().ais
	page := &api.agentsData().page
	for _, f := range free {
		id := f.agent + "/" + f.account
		ais.Accounts = append(ais.Accounts, heyaapi.AIAccount{ID: id, Label: f.label, Billing: "free", Entries: []string{id},
			Agents: []heyaapi.AIAccountItem{{ID: f.agent, Label: f.agentLabel}}, Models: items("GLM-5-3", "Kimi-K3")})
		page.Agents = append(page.Agents, heyaapi.AgentRow{ID: f.agent, Label: f.agentLabel, On: true,
			Accounts: []heyaapi.AgentAccount{{ID: f.account, Label: f.label, On: true, Cost: "free"}}})
	}
	// 小浣熊's seat failed signing in: it is signed in to in its app, so not 在终端里重新登录.
	ais.Accounts[len(ais.Accounts)-4].FailedSeats = []string{"pi/xhz:glm-5-3"}
	unauthorized := "401"
	api.seatStatus.Seats = append(api.seatStatus.Seats, heyaapi.SeatStatus{Name: "pi/xhz:glm-5-3", Error: &unauthorized})
	h := newTestApp(t, api, true)
	h.waitReady(t)
	ctx := context.Background()
	h.a.state.RefreshTeam(ctx)
	h.a.state.RefreshAgents(ctx)
	h.a.state.RefreshAccounts(ctx)
	h.a.state.RefreshProviders(ctx)
	h.a.state.RefreshSeatStatus(ctx)
	h.a.aiManaging = true
	tt := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		ui.Column(c).Fill().Children(func() { h.a.aiTab(c, h.a.state.Snapshot(), 1280) })
	}, 1280, 1400)
	tags := 0
	for _, text := range tt.Texts() {
		if text == "免费" {
			tags++
		}
	}
	if tags != len(free) {
		t.Fatalf("each free source tagged 免费 once: %d in %q", tags, tt.Texts())
	}
	if !tt.HasText("登录有问题") || tt.HasText("登录有问题：在终端里重新登录") {
		t.Fatalf("a free source's sign-in trouble does not send to the terminal: %q", tt.Texts())
	}
	for _, f := range free {
		mustLabel(t, tt, "启用 "+f.label)
		if hasLabel(tt, "详情 "+f.label) {
			t.Fatalf("a free source has no details page: %q", f.label)
		}
	}
	// After the 8 rows there were (subscriptions, API provider, older keys): last in the list.
	rows := h.a.aiProviderRows(h.a.state.Snapshot(), h.a.state.AgentsView(), h.a.state.AccountsView(), h.a.state.ProvidersView())
	if len(rows) != 12 || rows[8].kind != providerFree || rows[11].name != "workbuddy-cn" {
		t.Fatalf("8 rows then the 4 free ones: %+v", rows)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		h.a.settingsTab = tabAIs
		shot := ui.NewTester(h.a.settingsView, 1280, 1000)
		shot.Frame()
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
		saveShot(t, shot, filepath.Join(dir, "ai-providers-free-light.png"))
	}
	mustClick(t, tt, "启用 Qwen Code")
	d := api.agentsData()
	waitFor(t, func() bool {
		d.mu.Lock()
		defer d.mu.Unlock()
		return len(d.bodies) == 1
	})
	d.mu.Lock()
	defer d.mu.Unlock()
	if pauses := d.bodies[0].Pauses; len(pauses) != 1 || pauses[0].Target != "account:qwen-code/qwen" || !pauses[0].Paused {
		t.Fatalf("switching a free source off pauses its entry: %+v", pauses)
	}
}
