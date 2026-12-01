package main

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

//  第②b5步: heya's billing mark decides 订阅 / 按量付费; an older heya
// without it falls back to the guess by vendor and model cost.
func TestAIBillingFromHeyaFirst(t *testing.T) {
	var source heyaapi.AISource
	if err := json.Unmarshal([]byte(`{"id":"x/y","kind":"account","vendor":"api","billing":"subscription"}`), &source); err != nil || source.Billing != "subscription" {
		t.Fatalf("billing not read: %v %q", err, source.Billing)
	}
	sub := "subscription"
	for _, c := range []struct {
		name   string
		source heyaapi.AISource
		want   bool
	}{
		{"heya says subscription, vendor says nothing", heyaapi.AISource{Kind: "account", Vendor: "api", Billing: "subscription"}, true},
		{"heya says metered, though a Claude sign-in", heyaapi.AISource{Kind: "account", Vendor: "claude", Billing: "metered"}, false},
		{"heya says metered, though its models cost a subscription", heyaapi.AISource{Kind: "account", Billing: "metered", Models: []heyaapi.AIModel{{Cost: &sub}}}, false},
		{"older heya: a Claude sign-in", heyaapi.AISource{Kind: "account", Vendor: "claude"}, true},
		{"older heya: models billed by subscription", heyaapi.AISource{Kind: "account", Vendor: "示例厂商", Models: []heyaapi.AIModel{{Cost: &sub}}}, true},
		{"older heya: an API key", heyaapi.AISource{Kind: "account", Vendor: "api"}, false},
		{"a tool", heyaapi.AISource{Kind: "tool", Vendor: "claude", Billing: "subscription"}, false},
	} {
		if got := aiSubscriptionSource(c.source); got != c.want {
			t.Errorf("%s: subscription %v, want %v", c.name, got, c.want)
		}
	}
	for _, c := range []struct {
		row  aiProviderRow
		want string
	}{
		{aiProviderRow{kind: providerSubscription}, "订阅"},
		{aiProviderRow{kind: providerSubscription, billing: "metered"}, "按量付费"},
		{aiProviderRow{kind: providerLegacy}, "按量付费"},
		{aiProviderRow{kind: providerLegacy, billing: "subscription"}, "订阅"},
		{aiProviderRow{kind: providerMagpie}, "按量付费"},
	} {
		if got := aiBillingLabel(c.row); got != c.want {
			t.Errorf("%+v: tag %q, want %q", c.row, got, c.want)
		}
	}
	// In the list: heya saying the Claude sign-in is metered takes it off the
	// subscriptions; the rest stay as they were guessed.
	api := providersFixture(t)
	td := api.teamData()
	td.mu.Lock()
	for i := range td.ais.Sources {
		if td.ais.Sources[i].ID == "claude/default" {
			td.ais.Sources[i].Billing = "metered"
		}
	}
	td.mu.Unlock()
	_, tt := readyProviders(t, api)
	if tt.HasText("Claude 订阅") {
		t.Fatalf("heya says it is metered: not a subscription row: %q", tt.Texts())
	}
	mustLabel(t, tt, "ChatGPT 订阅")
}

// No 下一步 or 现在 under 供应商 ():
// not with providers, not without; nor the 分工 link that 下一步 had.
func TestAIProviderNoNextOrNowCards(t *testing.T) {
	gone := []string{"下一步", "现在", "能用的模型", "新任务默认", "可以开始用了。想让别的 Agent 做某类活，去分工看看；不设也行，都由主 Agent 来做。"}
	_, tt := readyProviders(t, providersFixture(t))
	for _, text := range gone {
		if tt.HasText(text) {
			t.Fatalf("with providers, %q should be gone: %q", text, tt.Texts())
		}
	}
	if hasLabel(tt, "去分工") {
		t.Fatal("no 去分工 link under 供应商")
	}

	empty := agentsFixture()
	td := empty.teamData()
	td.mu.Lock()
	td.ais.Sources = td.ais.Sources[1:] // only the tool
	td.mu.Unlock()
	_, tt = readyProviders(t, empty)
	for _, text := range gone {
		if tt.HasText(text) {
			t.Fatalf("without providers, %q should be gone: %q", text, tt.Texts())
		}
	}
}

// A subscription's sign-in (方案 B): 没登录 when heya says so, with
// 重新登录 where Heya can do it; 已登录 when heya says it is signed in. A seat
// that failed is said by its error label (需求屏 3): 401 → 登录有问题 with
// 重新登录, 503 → 服务暂时不可用（503）, an unknown label as it is, none →
// 出错了; only the sign-in problem offers 重新登录.
func TestAIProviderSignInStates(t *testing.T) {
	no, yes := false, true
	cases := []struct {
		name     string
		signedIn *bool
		state    string
		seatErr  string
		want     string
		relogin  bool
	}{
		{"signed out, Heya can sign in", &no, "idle", "", "没登录", true},
		{"seat failed 401", nil, "error", "401", "登录有问题", true},
		{"seat failed, heya's kind says signed out", nil, "error", "登录失效", "登录有问题", true},
		{"seat failed 503", nil, "error", "503", "服务暂时不可用（503）", false},
		{"seat failed 429", nil, "error", "429", "请求太多，稍后再试（429）", false},
		{"seat failed, unknown kind", nil, "error", "超时", "出错了（超时）", false},
		{"seat failed, no label", nil, "error", "", "出错了", false},
		{"signed in", &yes, "idle", "", "已登录 · 订阅 AI", false},
		{"nothing known", nil, "idle", "", "", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			api := agentsFixture()
			td := api.teamData()
			td.mu.Lock()
			td.ais.Sources[0].ID = "codex/sub"
			td.ais.Sources[0].Models[0].State = c.state
			seat := td.ais.Sources[0].Models[0].Seat
			td.mu.Unlock()
			api.accounts().list.Accounts[0].SignedIn = c.signedIn
			if c.seatErr != "" {
				label := c.seatErr
				api.mu.Lock()
				api.seatStatus.Seats = []heyaapi.SeatStatus{{Name: seat, State: "error", Error: &label}}
				api.mu.Unlock()
			}
			h, tt := readyProviders(t, api)
			h.a.state.RefreshSeatStatus(context.Background())
			tt.Frame()
			for _, text := range []string{"没登录", "登录有问题", "已登录 · 订阅 AI", "登录过期", "出错了", "服务暂时不可用（503）"} {
				if text != c.want && hasLabel(tt, text) {
					t.Fatalf("%q should not show: %q", text, tt.Texts())
				}
			}
			if c.want != "" {
				mustLabel(t, tt, c.want)
			} else if strings.Contains(strings.Join(tt.Texts(), " "), "已登录") {
				t.Fatalf("nothing known: no 已登录: %q", tt.Texts())
			}
			if hasLabel(tt, "重新登录 示例订阅") != c.relogin {
				t.Fatalf("重新登录 shown %v, want %v", !c.relogin, c.relogin)
			}
			if !c.relogin {
				return
			}
			asked := ""
			h.a.confirm = func(title, _, _, _ string) bool { asked = title; return false }
			mustClick(t, tt, "重新登录 示例订阅")
			waitFor(t, func() bool { return asked != "" })
			if asked != "重新登录" {
				t.Fatalf("asked %q", asked)
			}
		})
	}
	// Signed out where Heya cannot sign in (a Claude sign-in in the terminal).
	_, tt := readyProviders(t, providersFixture(t))
	mustLabel(t, tt, "没登录：在终端里重新登录")
	if hasLabel(tt, "重新登录 ChatGPT 订阅") {
		t.Fatal("no 重新登录 where Heya cannot do it")
	}
}

// 规则 under 分工: a block as wide as 分工, each rule with a ⋯
// menu (改, then 删除… last); the cross-vendor check is a switch that sends
// the guard as the checkbox did.
func TestDivisionRulesBlockMenuAndGuardSwitch(t *testing.T) {
	api := divisionFixture()
	h := readyTeam(t, api)
	tt := teamTester(h)
	showAgentSegment(h.a, tt, agentSegDivision)
	division, block := mustFind(t, tt, "你只管说要做什么。主 Agent 听懂以后，自己做或者交给别的 Agent，做完再找人把关。"), mustFind(t, tt, "规则")
	if block.X != division.X || block.Y <= division.Y || block.W < division.W {
		t.Fatalf("规则 is a block under 分工, as wide: %v %v", division, block)
	}
	for _, gone := range []string{"改", "删", "我的规则"} {
		if slices.Contains(tt.Texts(), gone) {
			t.Fatalf("%q should not be on the row: %q", gone, tt.Texts())
		}
	}
	mustClick(t, tt, "写代码 的更多操作")
	tt.Frame()
	edit, del := mustFind(t, tt, "改"), mustFind(t, tt, "删除…")
	if del.Y <= edit.Y {
		t.Fatalf("删除… comes after 改: %v %v", edit, del)
	}
	mustLabel(t, tt, "改 写代码")
	mustLabel(t, tt, "删除 写代码")
	*h.a.agentMenu("card:rule:1") = false
	tt.Frame()

	if _, ok := tt.AccessByRole(ui.RoleCheckBox, "换一家公司检查"); ok {
		t.Fatal("the check is no checkbox now")
	}
	sw, ok := tt.AccessByRole(ui.RoleSwitch, "换一家公司检查")
	if !ok || !sw.Checked {
		t.Fatalf("the check should be a switch, on: %v %+v", ok, sw)
	}
	tt.ClickAt(sw.Bounds.X+sw.Bounds.W/2, sw.Bounds.Y+sw.Bounds.H/2)
	h.waitUntil(t, "换一家检查关掉", func(s appstate.Snapshot) bool {
		return !s.Team.Busy && s.Team.Policy != nil && !s.Team.Policy.Guards["cross-vendor-review"]
	})
	d := api.teamData()
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.calls) != 1 || d.calls[0] != "POST /app/team/guard" {
		t.Fatalf("calls %v", d.calls)
	}
	body := d.bodies[0]
	if body["guard"] != "cross-vendor-review" || body["enabled"] != false || body["expectedUpdatedAt"] != int64(7) {
		t.Fatalf("body %v", body)
	}
}

// An API key under Claude Code in the catalog: its vendor is
// the runner, claude, yet heya says it is metered — so it is no subscription
// row, and the list has it once, as the older API key it is.
func TestAIMeteredKeyUnderClaudeListedOnce(t *testing.T) {
	api := providersFixture(t)
	td := api.teamData()
	td.mu.Lock()
	td.ais.Sources = append(td.ais.Sources, heyaapi.AISource{ID: "claude-code/relaykey", Label: "中转 Claude", Kind: "account", Vendor: "claude", Billing: "metered"})
	td.mu.Unlock()
	d := api.agentsData()
	d.mu.Lock()
	d.page.Agents = append(d.page.Agents, heyaapi.AgentRow{ID: "claude-code", Label: "Claude Code", On: true,
		Accounts: []heyaapi.AgentAccount{{ID: "relaykey", Credential: "relaykey", Label: "中转 Claude", On: true, Cost: "metered"}}})
	d.mu.Unlock()
	p := api.providersData()
	p.list.Legacy = append(p.list.Legacy, heyaapi.AILegacyProvider{Account: "relaykey", Label: "中转 Claude", Agent: "claude", Kind: "api", Legacy: true})
	h, tt := readyProviders(t, api)
	rows := h.a.aiProviderRows(h.a.state.Snapshot(), h.a.state.AgentsView(), h.a.state.AccountsView(), h.a.state.ProvidersView())
	n := 0
	for _, row := range rows {
		if row.name == "中转 Claude" {
			n++
			if row.kind != providerLegacy || aiBillingLabel(row) != "按量付费" {
				t.Fatalf("the key is an older API key, metered: %+v", row)
			}
		}
	}
	if n != 1 {
		t.Fatalf("the key is listed once, not also as a subscription: %d", n)
	}
	mustLabel(t, tt, "中转 Claude")
}
