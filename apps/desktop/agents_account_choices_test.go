package main

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

func friendAccountFixture() *testAPI {
	api := agentsFixture()
	model := func(id, label string) heyaapi.AgentModel { return heyaapi.AgentModel{ID: id, Label: label, On: true} }
	sub := pairAccount("sub", model("@default", "工具默认"))
	sub.Label, sub.Cost = "订阅", "subscription"
	pi := pairAccount("api", model("claude-opus-5", "Opus 5"))
	pi.Label, pi.APIHost = "中转", "relay.example.com"
	wrong := pairAccount("wrong-pi", model("@default", "工具默认"))
	wrong.Label, wrong.Credential, wrong.APIHost = "pi", "wrong-pi", "relay.example.com"
	api.agentsData().page.Agents = []heyaapi.AgentRow{
		{ID: "claude-code", Label: "Claude Code", On: true, Accounts: []heyaapi.AgentAccount{sub}},
		{ID: "pi", Label: "pi", On: true, Accounts: []heyaapi.AgentAccount{pi}},
		{ID: "codex", Label: "Codex", On: false, Accounts: []heyaapi.AgentAccount{wrong}},
	}
	main := heyaapi.AgentPick{Agent: "claude-code", Account: "sub", Model: "@default"}
	api.agentsData().page.Labels = map[string]string{main.Key(): "Claude Code · 订阅 · 工具默认"}
	api.agentsData().page.Team = heyaapi.AgentTeam{Rev: "rev", Main: main, Hand: map[string]heyaapi.AgentLane{
		"change":   {Primary: heyaapi.AgentAssignment{Kind: "self"}},
		"check":    {Primary: heyaapi.AgentAssignment{Kind: "self"}},
		"research": {Primary: heyaapi.AgentAssignment{Kind: "self"}},
	}}
	api.accounts().list = heyaapi.AccountsResponse{Accounts: []heyaapi.Account{{Name: "wrong-pi", Label: "pi", Kind: "api", Agent: "codex", Disabled: true}}}
	return api
}

func TestAgentFriendPickerShowsToolAndDefaultMaker(t *testing.T) {
	api := friendAccountFixture()
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	pickSteps3(t, tt, "更换做完把关首选", "Anthropic")
	if !slices.Contains(tt.Texts(), "工具默认") {
		t.Errorf("Claude subscription default missing under Anthropic: %v", tt.Texts())
	}
	if !strings.Contains(strings.Join(tt.Texts(), "\n"), "pi · 中转") {
		t.Errorf("pi tool missing from model rows: %v", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
		saveShot(t, tt, filepath.Join(dir, "agent-check-picker.png"))
	}
	choices := h.a.agentPickChoices(api.agentsData().page, "check", h.a.state.Snapshot())
	for _, c := range choices {
		if c.account == "codex/wrong-pi" && c.maker != "" {
			t.Errorf("relay default guessed as %s", c.maker)
		}
	}
}

func TestAgentPausedAccountDeleteAndReasons(t *testing.T) {
	for _, used := range []bool{false, true} {
		t.Run(map[bool]string{false: "unused", true: "used"}[used], func(t *testing.T) {
			api := friendAccountFixture()
			if used {
				api.accounts().list.Accounts[0].Seats = []heyaapi.AccountSeat{{Name: "lane:check", Label: "lane:check"}}
				for id := 1; id <= 130; id++ {
					name := "task:" + strconv.Itoa(id)
					api.accounts().list.Accounts[0].Seats = append(api.accounts().list.Accounts[0].Seats, heyaapi.AccountSeat{Name: name, Label: name})
				}
				api.accounts().list.Accounts[0].Main = true
			}
			h, tt := readyAgents(t, api)
			h.a.ask = func(_, _, _, _ string) bool { return true }
			showAgentSegment(h.a, tt, agentSegAgents)
			mustClick(t, tt, "未启用 1 个")
			tt.Frame()
			openAgentTool(t, h.a, tt, "Codex", true)
			mustClick(t, tt, "pi 的操作")
			tt.Frame()
			if used {
				for _, want := range []string{"不能删除：主聊天 · 做完把关 · 130 个任务 正在使用。"} {
					if !strings.Contains(strings.Join(tt.Texts(), "\n"), want) {
						t.Errorf("delete menu missing %s: %v", want, tt.Texts())
					}
				}
			}
			if used && strings.Contains(strings.Join(tt.Texts(), "\n"), "#") {
				t.Fatal("delete menu exposed an internal reference number")
			}
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				if err := os.MkdirAll(dir, 0755); err != nil {
					t.Fatal(err)
				}
				saveShot(t, tt, filepath.Join(dir, "agent-delete-"+map[bool]string{false: "unused", true: "used"}[used]+".png"))
			}
			_ = tt.Click("删除 pi")
			tt.Frame()
			if used {
				if len(api.accounts().asked()) != 0 {
					t.Fatal("used account deletion was sent")
				}
			} else {
				waitFor(t, func() bool { return slices.Contains(api.accounts().asked(), "remove:wrong-pi") })
				// The server drops the empty tool; its refreshed page leaves the detail view.
				d := api.agentsData()
				d.mu.Lock()
				d.page.Agents = slices.DeleteFunc(d.page.Agents, func(agent heyaapi.AgentRow) bool { return agent.ID == "codex" })
				d.mu.Unlock()
				h.a.state.RefreshAgents(context.Background())
				tt.Frame()
				if h.a.agentsTool != "" || hasLabel(tt, "详情 Codex") {
					t.Fatal("deleted tool remained in the page")
				}
			}
		})
	}
}

// The same model on two tools and two identically named accounts stays selectable.
func TestAgentPickerKeepsEachToolAccountSelectable(t *testing.T) {
	api := friendAccountFixture()
	page := api.agentsData().page
	first := page.Agents[1].Accounts[0]
	second := first
	second.ID = "other"
	page.Agents[1].Accounts = append(page.Agents[1].Accounts, second)
	page.Agents[0].Accounts[0].Models = first.Models
	a := &App{}
	for _, lane := range []string{"change", "check", "research", "main"} {
		choices := a.agentPickChoices(page, lane, appstate.Snapshot{})
		for _, target := range []struct{ label, account string }{
			{"pi · 中转 (api)", "pi/api"}, {"pi · 中转 (other)", "pi/other"}, {"Claude Code · 订阅", "claude-code/sub"},
		} {
			selected := pickAt{}
			browse := &pickerBrowse{open: true, maker: "anthropic"}
			tt := ui.NewTester(func(c *ui.Context) {
				pickSteps(c, browse, pickMenu{choices: choices, stage: true, pick: func(at pickAt, done bool) { selected = at }})
			}, 700, 600)
			tt.Frame()
			mustClick(t, tt, target.label)
			tt.Frame()
			if selected.account != target.account || selected.model != "claude-opus-5" {
				t.Fatalf("%s selected %+v", lane, selected)
			}
		}
	}
	// Codex subscription default stays OpenAI, even as relay defaults stay unknown.
	page.Agents[2].Accounts[0].APIHost = ""
	for _, choice := range a.agentPickChoices(page, "check", appstate.Snapshot{}) {
		if choice.account == "codex/wrong-pi" && choice.maker != "openai" {
			t.Fatal(choice.maker)
		}
	}
}

func TestAgentAccountReferenceLabels(t *testing.T) {
	for _, lang := range []string{"zh-Hans", "en"} {
		t.Run(lang, func(t *testing.T) {
			showLanguage(t, ui.NewTester(func(c *ui.Context) {}, 100, 100), lang)
			for _, tc := range []struct {
				name    string
				account heyaapi.Account
				zh, en  string
			}{
				{"empty", heyaapi.Account{}, "", ""},
				{"singular", heyaapi.Account{Seats: []heyaapi.AccountSeat{{Name: "task:148"}, {Name: "rule:7"}}}, "1 个任务 · 1 条规则", "1 task · 1 rule"},
				{"plural-and-duplicates", heyaapi.Account{Seats: []heyaapi.AccountSeat{{Name: "task:148"}, {Name: "rule:7"}, {Name: "task:149"}, {Name: "rule:8"}, {Name: "task:148"}, {Name: "rule:7"}}}, "2 个任务 · 2 条规则", "2 tasks · 2 rules"},
				{"five", heyaapi.Account{Main: true, Seats: []heyaapi.AccountSeat{{Name: "main"}, {Name: "lane:change"}, {Name: "lane:check"}, {Name: "lane:research"}, {Name: "old-seat", Label: "Legacy"}}},
					locales.AgentsUsageMain() + " · " + locales.AgentsChange() + " · " + locales.AgentsCheck() + " · " + locales.AgentsResearch() + " · Legacy",
					locales.AgentsUsageMain() + " · " + locales.AgentsChange() + " · " + locales.AgentsCheck() + " · " + locales.AgentsResearch() + " · Legacy"},
				{"overflow", heyaapi.Account{Seats: []heyaapi.AccountSeat{{Name: "a"}, {Name: "task:148"}, {Name: "b", Label: "Bee"}, {Name: "rule:7"}, {Name: "c"}, {Name: "d"}, {Name: "e"}}}, "a · 1 个任务 · Bee · 1 条规则 · c 等 7 处", "a · 1 task · Bee · 1 rule · c (7 uses total)"},
			} {
				t.Run(tc.name, func(t *testing.T) {
					want := tc.zh
					if lang == "en" {
						want = tc.en
					}
					if got := accountUseLabels(tc.account); got != want {
						t.Fatalf("got %q, want %q", got, want)
					}
				})
			}
		})
	}
}
