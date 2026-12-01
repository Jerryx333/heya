package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// readyAIPage draws Settings → AI alone in a content area as wide as the
// tester, on the segment it opens with.
func readyAIPage(t *testing.T, width, height int) (*testApp, *ui.Tester) {
	t.Helper()
	h := newTestApp(t, agentsFixture(), true)
	h.waitReady(t)
	h.a.state.RefreshAgents(context.Background())
	h.a.state.RefreshAccounts(context.Background())
	h.a.state.RefreshProviders(context.Background())
	tt := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		ui.Column(c).Fill().Children(func() { h.a.aiTab(c, h.a.state.Snapshot(), float32(width)) })
	}, width, height)
	return h, tt
}

func mustFind(t *testing.T, tt *ui.Tester, text string) ui.Rect {
	t.Helper()
	r, ok := tt.Find(text)
	if !ok {
		t.Fatalf("no %q: %v", text, tt.Texts())
	}
	return r
}

//: division opens first; management keeps provider, Agent and usage views.
func TestAIPageSegmentsAndHeading(t *testing.T) {
	h, tt := readyAIPage(t, 1280, 1800)
	mustLabel(t, tt, "主 Agent")
	for _, label := range []string{"看供应商", "看Agent", "看分工", "看用量"} {
		if hasLabel(tt, label) {
			t.Fatalf("top-level segment remains: %s", label)
		}
	}
	mustClick(t, tt, "账号和 Agent ›")
	tt.Frame()
	mustLabel(t, tt, "已连接的账号和 Agent")
	mustClick(t, tt, "看Agent")
	tt.Frame()
	mustLabel(t, tt, "示例工具")
	mustClick(t, tt, "看用量")
	tt.Frame()
	mustLabel(t, tt, "还没有额度数据：用 Claude Code 跑过一次任务后会出现。")
	mustClick(t, tt, "分工")
	tt.Frame()
	mustLabel(t, tt, "主 Agent")
	if h.a.aiManaging {
		t.Fatal("breadcrumb did not return")
	}
}

//: four segments, no 规则; the rules are under 分工, and a page that
// remembered the rules segment opens on 分工.
func TestAIPageRulesUnderDivision(t *testing.T) {
	h, tt := readyAIPage(t, 1280, 3000)
	if hasLabel(tt, "看规则") {
		t.Fatal("no rules segment")
	}
	h.a.agentsSeg = agentSegRules
	tt.Frame()
	division, block, rule := mustFind(t, tt, "分工"), mustFind(t, tt, "规则"), mustFind(t, tt, "写代码")
	if block.Y < division.Y || block.Y > rule.Y || block.X > 48 {
		t.Fatalf("the rules are a block under the division, at the body's left: %v %v %v", division, block, rule)
	}
	if got := agentSegmentOf(h.a.agentsSegments(h.a.state.Snapshot()), agentSegRules); got != agentSegProviders {
		t.Fatalf("remembered rules should fall back to 分工: %q", got)
	}
}

// 供应商 has no cards under its list ():
// no 下一步, no 现在 and no API provider status, wide or narrow; a body is just
// what it holds.
func TestAIPageNoCardsUnderTheBody(t *testing.T) {
	const body = "供应商决定你从哪里用到模型、怎么收费。停用一个，它下面的模型都暂时不用。"
	for _, width := range []int{1280, 700} {
		h, tt := readyAIPage(t, width, 1600)
		h.a.aiManaging = true
		tt.Frame()
		mustFind(t, tt, body)
		for _, gone := range []string{"下一步", "现在", "能用的模型", "新任务默认", "已安装 · 正常", "没找到", "只管按量付费的供应商；用到时才调用，不常驻。"} {
			if _, ok := tt.Find(gone); ok {
				t.Fatalf("%d: %q should be gone from under 供应商", width, gone)
			}
		}
	}
	none := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		ui.Column(c).Fill().Children(func() { aiPageBody(c, func() { ui.Text(c, "正文") }) })
	}, 1100, 800)
	if texts := none.Texts(); len(texts) != 1 {
		t.Fatalf("a body is only what it holds: %q", texts)
	}
}

// HEYA_SHOT=<dir>: the page in Settings, light and dark, wide (1280) and
// narrow (900), and a very narrow light one (640); 分工 light and dark, and light with a
// rule's ⋯ menu open.
func TestAIPageShots(t *testing.T) {
	for _, shot := range []struct {
		name          string
		width, height int
		dark          bool
	}{
		{"wide-light", 1280, 800, false},
		{"wide-dark", 1280, 800, true},
		{"narrow-light", 900, 800, false},
		{"narrow-dark", 900, 800, true},
		{"tiny-light", 640, 800, false},
		{"tiny-dark", 640, 800, true},
		{"division-light", 1280, 1100, false},
		{"division-dark", 1280, 1100, true},
		{"division-menu-light", 1280, 1100, false},
		{"agents-light", 1280, 800, false},
		{"agents-dark", 1280, 800, true},
		{"management-light", 1280, 800, false},
		{"management-dark", 1280, 800, true},
	} {
		api := agentsFixture()
		// Two tasks name the account: the Agent row says so (第 7 屏).
		api.accounts().list.Accounts[0].Seats = append(api.accounts().list.Accounts[0].Seats,
			heyaapi.AccountSeat{Name: "task:12"}, heyaapi.AccountSeat{Name: "task:15"})
		h := newTestApp(t, api, true)
		h.waitReady(t)
		h.a.state.RefreshAgents(context.Background())
		h.a.state.RefreshTeam(context.Background())
		h.a.state.RefreshSeatStatus(context.Background())
		h.a.state.RefreshProviders(context.Background())
		h.a.state.RefreshAccounts(context.Background())
		h.a.settingsTab = tabAIs
		if strings.HasPrefix(shot.name, "division") {
			h.a.agentsSeg = agentSegDivision
		}
		if strings.HasPrefix(shot.name, "management") {
			h.a.aiManaging = true
		}
		if strings.HasPrefix(shot.name, "agents") {
			h.a.aiManaging = true
			h.a.agentsSeg = agentSegAgents
		}
		if strings.HasSuffix(shot.name, "menu-light") {
			*h.a.agentMenu("card:rule:1") = true // 写代码's ⋯ open
		}
		tt := ui.NewTester(h.a.settingsView, shot.width, shot.height)
		tt.SetDark(shot.dark)
		tt.Frame()
		if strings.HasPrefix(shot.name, "tiny-") {
			const backup = "接口工具 · 接口账号 · 接口模型 · 低"
			name, ok := tt.Find(backup)
			deleteButton, buttonOK := tt.AccessByRole(ui.RoleButton, locales.AgentsBackupAction(locales.AgentsChange(), 2, locales.CommonDelete()))
			button := deleteButton.Bounds
			if !ok || name.H < 25 || !buttonOK || name.X+name.W > button.X || button.X+button.W > float32(shot.width) ||
				button.Y+button.H/2 < name.Y || button.Y+button.H/2 > name.Y+name.H {
				t.Errorf("%s: want full wrapped backup to the left of centered delete button, name %v (found %v), delete %v (found %v)", shot.name, name, ok, button, buttonOK)
			}
		}
		if h.a.aiManaging {
			mustLabel(t, tt, "看供应商")
		}
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			if err := os.MkdirAll(dir, 0755); err != nil {
				t.Fatal(err)
			}
			saveShot(t, tt, filepath.Join(dir, "ai-frame-"+shot.name+".png"))
		}
	}
}

// Agent (第 7 屏,  11-21): the tools are listed once, with no cards
// under them repeating them; a tool whose accounts tasks name says how many
// on its small line, each task once; a grey line under the list says how
// the direct row comes, until there is one.
func TestAIPageAgentSegmentNoRepeats(t *testing.T) {
	api := agentsFixture()
	accounts := api.accounts()
	accounts.list.Accounts[0].Seats = append(accounts.list.Accounts[0].Seats,
		heyaapi.AccountSeat{Name: "task:12", Label: "task:12"}, heyaapi.AccountSeat{Name: "task:12", Label: "task:12"},
		heyaapi.AccountSeat{Name: "task:15", Label: "task:15"}, heyaapi.AccountSeat{Name: "rule:3", Label: "rule:3"})
	_, tt := readyAgents(t, api)
	for _, name := range []string{"示例工具", "资料工具"} {
		n := 0
		for _, text := range tt.Texts() {
			if text == name {
				n++
			}
		}
		if n != 1 {
			t.Fatalf("%s is listed once, no card repeats it: %q", name, tt.Texts())
		}
	}
	for _, card := range []string{"Claude Code", "Codex", "Heya 直连", "下一步", "现在"} {
		if hasLabel(tt, card) {
			t.Fatalf("no card %q under the tools: %q", card, tt.Texts())
		}
	}
	mustLabel(t, tt, "示例账号 · 默认 示例模型 · 2 个任务在用")
	mustLabel(t, tt, "免费账号 · 默认 资料模型")
	note := "加了 Anthropic 官方 API 密钥后，这里会多一行「Heya 直连」（Heya 自己调用模型，不经过 Claude Code / Codex）。"
	if n, tool := mustFind(t, tt, note), mustFind(t, tt, "资料工具"); n.Y < tool.Y {
		t.Fatal("the note is under the tools")
	}

	d := api.agentsData()
	d.mu.Lock()
	d.page.Agents = append(d.page.Agents, heyaapi.AgentRow{ID: "claude-api", Label: "Heya 直连", On: true, LeadOnly: true})
	d.mu.Unlock()
	_, tt = readyAgents(t, api)
	mustLabel(t, tt, "Heya 直连")
	if tt.HasText(note) {
		t.Fatal("with the direct row there, no note on how it comes")
	}
}
