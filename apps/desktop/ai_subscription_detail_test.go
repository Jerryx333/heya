package main

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

//  第②b6步: a subscription's details, one account only.

// openSubscription draws 供应商 with everything read and opens a
// subscription's details.
func openSubscription(t *testing.T, api *testAPI, name string) (*testApp, *ui.Tester) {
	t.Helper()
	h, tt := readyProviders(t, api)
	h.a.state.RefreshSeatStatus(context.Background())
	tt.Frame()
	mustClick(t, tt, "详情 "+name)
	tt.Frame()
	return h, tt
}

// setSubAccount changes /api/accounts' sub account (the 示例订阅's).
func setSubAccount(api *testAPI, change func(*heyaapi.Account)) {
	a := api.accounts()
	a.mu.Lock()
	defer a.mu.Unlock()
	change(&a.list.Accounts[0])
}

// The row's › opens the details: path, the blocks in order; 供应商 goes back.
func TestAISubscriptionDetailOpensAndGoesBack(t *testing.T) {
	h, tt := openSubscription(t, providersFixture(t), "示例订阅")
	if !h.a.aiDetail.sub || h.a.aiDetail.id != "codex/sub" {
		t.Fatalf("the subscription's details should be open: %+v", h.a.aiDetail)
	}
	if tt.HasText("Kimi") || tt.HasText("老中转") {
		t.Fatalf("the details replace the list: %q", tt.Texts())
	}
	path, name := mustFind(t, tt, "回到供应商列表"), mustFind(t, tt, "示例订阅")
	if path.Y > 160 || path.X > 40 || name.X <= path.X {
		t.Fatalf("供应商 › name at the top left: %v %v", path, name)
	}
	mustLabel(t, tt, "启用 示例订阅")
	mustLabel(t, tt, "示例订阅 的更多操作")
	var last ui.Rect
	for i, block := range []string{"账号", "模型", "能在哪些 Agent 里用", "正在用这个订阅"} {
		r := mustFind(t, tt, block)
		if i > 0 && r.Y <= last.Y {
			t.Fatalf("%s should be under the block before: %v %v", block, r, last)
		}
		last = r
	}
	for _, word := range []string{"主号", "备用"} {
		for _, text := range tt.Texts() {
			if text == word {
				t.Fatalf("one account: no %q", word)
			}
		}
	}
	mustClick(t, tt, "回到供应商列表")
	tt.Frame()
	if h.a.aiDetail.id != "" || !tt.HasText("Kimi") {
		t.Fatalf("供应商 goes back to the list: %q", tt.Texts())
	}
}

// The account card: a week window says 本周已用 N% and when it resets; the
// 5-hour one too; none says 还没读到额度.
func TestAISubscriptionDetailQuota(t *testing.T) {
	api := providersFixture(t)
	resets := time.Now().Add(50 * time.Hour).UnixMilli()
	td := api.teamData()
	td.mu.Lock()
	td.ais.Sources[0].Quota = []heyaapi.QuotaWindow{{Window: "5h", Used: 12, ResetsAt: &resets}, {Window: "week", Used: 42, ResetsAt: &resets}}
	td.mu.Unlock()
	h, tt := openSubscription(t, api, "示例订阅")
	week, five := mustFind(t, tt, "本周已用 42%"), mustFind(t, tt, "5 小时已用 12%")
	if five.Y <= week.Y {
		t.Fatalf("the week first, then 5 hours: %v %v", week, five)
	}
	mustLabel(t, tt, quotaResetLabel(resets))
	if tt.HasText("还没读到额度") {
		t.Fatal("quota read: no 还没读到额度")
	}
	mustClick(t, tt, "回到供应商列表")
	tt.Frame()
	mustClick(t, tt, "详情 ChatGPT 订阅")
	tt.Frame()
	if !h.a.aiDetail.sub {
		t.Fatal("ChatGPT 订阅's details should be open")
	}
	mustLabel(t, tt, "还没读到额度")
}

// The account's sign-in, in the list's words: 已登录, 没登录 (with 重新登录
// where Heya can), 登录有问题, 出错了（类别）.
func TestAISubscriptionDetailSignIn(t *testing.T) {
	no, yes := false, true
	for _, c := range []struct {
		name     string
		signedIn *bool
		seatErr  string
		want     string
		relogin  bool
	}{
		{"signed in", &yes, "", "已登录", false},
		{"signed out", &no, "", "没登录", true},
		{"sign-in trouble", nil, "401", "登录有问题", true},
		{"failed, a kind", nil, "超时", "出错了（超时）", false},
	} {
		t.Run(c.name, func(t *testing.T) {
			api := providersFixture(t)
			setSubAccount(api, func(a *heyaapi.Account) { a.SignedIn = c.signedIn })
			if c.seatErr != "" {
				td := api.teamData()
				td.mu.Lock()
				td.ais.Sources[0].Models[0].State = "error"
				seat := td.ais.Sources[0].Models[0].Seat
				td.mu.Unlock()
				label := c.seatErr
				api.mu.Lock()
				api.seatStatus.Seats = []heyaapi.SeatStatus{{Name: seat, State: "error", Error: &label}}
				api.mu.Unlock()
			}
			h, tt := openSubscription(t, api, "示例订阅")
			mustLabel(t, tt, c.want)
			if hasLabel(tt, "重新登录 示例订阅") != c.relogin {
				t.Fatalf("重新登录 shown %v, want %v: %q", !c.relogin, c.relogin, tt.Texts())
			}
			// The ⋯ menu offers 重新登录 where the card does.
			mustClick(t, tt, "示例订阅 的更多操作")
			tt.Frame()
			if c.relogin {
				asked := ""
				h.a.confirm = func(title, _, _, _ string) bool { asked = title; return false }
				mustClick(t, tt, "重新登录 示例订阅")
				waitFor(t, func() bool { return asked == "重新登录" })
			} else if hasLabel(tt, "重新登录") {
				t.Fatalf("no 重新登录 in the menu: %q", tt.Texts())
			}
		})
	}
}

// The models are the Agent page's rows for this account; the Agents block
// says it serves its own Agent only.
func TestAISubscriptionDetailModelsAndAgents(t *testing.T) {
	_, tt := openSubscription(t, providersFixture(t), "示例订阅")
	for _, label := range []string{"示例模型", "默认强度", "开关 示例模型"} {
		if _, ok := tt.Find(label); !ok {
			t.Fatalf("no %q in the models: %q", label, tt.Texts())
		}
	}
	mustLabel(t, tt, "示例工具")
	mustLabel(t, tt, "在用")
	mustLabel(t, tt, "订阅只能给 示例工具 用")
	if hasLabel(tt, "给 Codex 用") {
		t.Fatal("no switch per Agent: the top right one is it")
	}
	// Claude Code's own subscription: Claude Code is its row, not twice.
	api := agentsShotFixture()
	_, tt = openSubscription(t, api, "Claude 订阅")
	for _, model := range []string{"Opus 5.5", "Sonnet 5.5"} {
		mustLabel(t, tt, model)
	}
	n := 0
	for _, text := range tt.Texts() {
		if text == "Claude Code" {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("Claude Code once in the Agents block, got %d: %q", n, tt.Texts())
	}
	mustLabel(t, tt, "订阅只能给 Claude Code 用")
}

// 正在用这个订阅: tasks counted once each; none says so.
func TestAISubscriptionDetailUses(t *testing.T) {
	api := providersFixture(t)
	setSubAccount(api, func(a *heyaapi.Account) {
		a.Seats = []heyaapi.AccountSeat{{Name: "task:7"}, {Name: "task:7"}, {Name: "task:9"}, {Name: "codex/sub", Label: "示例座位"}}
		a.Main = true
	})
	_, tt := openSubscription(t, api, "示例订阅")
	mustLabel(t, tt, "2 个任务在用")
	mustLabel(t, tt, "主聊天")
	mustLabel(t, tt, "示例座位")

	api = providersFixture(t)
	setSubAccount(api, func(a *heyaapi.Account) { a.Seats = nil })
	_, tt = openSubscription(t, api, "示例订阅")
	mustLabel(t, tt, "现在没有任务在用")
}

// 删除: grey with why while in use; otherwise asked, sent, back to the list.
func TestAISubscriptionDetailDeletes(t *testing.T) {
	api := providersFixture(t)
	h, tt := openSubscription(t, api, "示例订阅")
	mustClick(t, tt, "示例订阅 的更多操作")
	tt.Frame()
	mustLabel(t, tt, "删除这个订阅")
	mustLabel(t, tt, "不能删除：示例账号 正在使用。")
	asked := false
	h.a.confirm = func(string, string, string, string) bool { asked = true; return true }
	_ = tt.Click("删除 示例订阅")
	tt.Frame()
	if asked || len(api.accounts().asked()) != 0 {
		t.Fatal("in use: 删除 does nothing")
	}

	api = providersFixture(t)
	setSubAccount(api, func(a *heyaapi.Account) { a.Seats = nil })
	h, tt = openSubscription(t, api, "示例订阅")
	mustClick(t, tt, "示例订阅 的更多操作")
	tt.Frame()
	if hasLabel(tt, "不能删除：示例账号 正在使用。") {
		t.Fatal("not in use: no reason")
	}
	question := ""
	h.a.confirm = func(title, _, _, _ string) bool {
		if h.a.aiDetail.deleting {
			t.Error("delete progress visible before confirmation")
		}
		question = title
		return true
	}
	mustClick(t, tt, "删除 示例订阅")
	tt.Frame()
	if !slices.Contains(api.accounts().asked(), "remove:sub") || h.a.aiDetail.id != "" {
		t.Fatalf("deleted: back to the list: %q %+v", api.accounts().asked(), h.a.aiDetail)
	}
	tt.Frame()
	if question != "删除来源" || !tt.HasText("Kimi") {
		t.Fatalf("asked %q, then back to the list: %q", question, tt.Texts())
	}
}

// Screenshots: light and dark with quota and two tasks, and one signed out.
func TestAISubscriptionDetailShots(t *testing.T) {
	for _, shot := range []struct {
		name      string
		dark, out bool
	}{
		{"light", false, false},
		{"dark", true, false},
		{"signed-out-light", false, true},
	} {
		api := agentsShotFixture()
		resets := time.Now().Add(60 * time.Hour).UnixMilli()
		five := time.Now().Add(3 * time.Hour).UnixMilli()
		td := api.teamData()
		td.ais.Sources[0].Quota = []heyaapi.QuotaWindow{{Window: "week", Used: 42, ResetsAt: &resets}, {Window: "5h", Used: 18, ResetsAt: &five}}
		yes, no := true, false
		d := api.agentsData()
		d.page.Agents[0].SignedIn = &yes
		if shot.out {
			d.page.Agents[0].SignedIn = &no
		}
		a := api.accounts()
		a.list.Accounts[0].Seats = []heyaapi.AccountSeat{{Name: "task:12"}, {Name: "task:12"}, {Name: "task:15"}, {Name: "claude-opus", Label: "Claude Opus 座位"}}
		a.list.Accounts[0].Main = true
		h := newTestApp(t, api, true)
		h.waitReady(t)
		ctx := context.Background()
		h.a.state.RefreshTeam(ctx)
		h.a.state.RefreshAgents(ctx)
		h.a.state.RefreshAccounts(ctx)
		h.a.state.RefreshProviders(ctx)
		h.a.settingsTab = tabAIs
		h.a.aiManaging = true
		tt := ui.NewTester(h.a.settingsView, 1280, 1000)
		tt.SetDark(shot.dark)
		tt.Frame()
		mustClick(t, tt, "详情 Claude 订阅")
		tt.Frame()
		mustLabel(t, tt, "2 个任务在用")
		if shot.out {
			mustLabel(t, tt, "没登录：在终端里重新登录")
		} else {
			mustLabel(t, tt, "本周已用 42%")
		}
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			if err := os.MkdirAll(dir, 0755); err != nil {
				t.Fatal(err)
			}
			saveShot(t, tt, filepath.Join(dir, "ai-subscription-detail-"+shot.name+".png"))
		}
	}
}
