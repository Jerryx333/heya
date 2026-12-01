package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/i18n"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

func agentsShotFixture() *testAPI {
	api := agentsFixture()
	yes, no := true, false
	model := func(id, label, effort string, on bool) heyaapi.AgentModel {
		return heyaapi.AgentModel{ID: id, Label: label, DefaultEffort: effort, On: on, Efforts: []string{"low", "medium", "high", "xhigh", "max"}}
	}
	opus := model("claude-opus-5-5", "Opus 5.5", "low", true)
	sonnet := model("claude-sonnet-5-5", "Sonnet 5.5", "low", true)
	alias := model("opus", "opus", "low", true)
	alias.AliasOf = opus.ID
	sub := heyaapi.AgentAccount{ID: "sub", Credential: "claude-sub", Label: "Claude 订阅", Cost: "subscription", On: true, Private: true, Default: "opus@low",
		Models: []heyaapi.AgentModel{opus, alias, model("claude-fable-5-2", "Fable 5.2", "medium", true), sonnet, model("claude-haiku-5-5", "Haiku 5.5", "low", false)}}
	paidOpus := opus
	paidOpus.DefaultEffort = "medium"
	paid := heyaapi.AgentAccount{ID: "api", Credential: "claude-api", Label: "Claude 官方 API", Cost: "metered", APIHost: "api.anthropic.com", On: true, Default: opus.ID + "@medium", Models: []heyaapi.AgentModel{paidOpus, sonnet}}
	account := func(id, label, modelID, modelLabel string) heyaapi.AgentAccount {
		return heyaapi.AgentAccount{ID: id, Label: label, On: true, Cost: "subscription", Default: modelID, Models: []heyaapi.AgentModel{model(modelID, modelLabel, "high", true)}}
	}
	d := api.agentsData()
	d.page.Agents = []heyaapi.AgentRow{
		{ID: "claude-code", Label: "Claude Code", On: true, Installed: &yes, Accounts: []heyaapi.AgentAccount{sub, paid}},
		{ID: "pi", Label: "pi", On: true, Installed: &yes, SignedIn: &yes, Accounts: []heyaapi.AgentAccount{account("deepseek", "DeepSeek 官方接口", "deepseek-v4-1", "DeepSeek V4.1"), account("xhz", "小浣熊", "sn-sensenova-6-8-flash", "SenseNova 6.8 Flash")}},
		{ID: "codex", Label: "Codex", On: true, Installed: &yes, SignedIn: &yes, Accounts: []heyaapi.AgentAccount{account("chatgpt", "ChatGPT 订阅", "gpt-6.1", "GPT 6.1")}},
		{ID: "opencode", Label: "OpenCode", On: false, Installed: &yes, Accounts: []heyaapi.AgentAccount{account("api", "OpenAI API", "gpt-6.1", "GPT 6.1")}},
		{ID: "qwen-code", Label: "Qwen Code", On: true, Installed: &no, Accounts: []heyaapi.AgentAccount{account("free", "Qwen 免费账号", "qwen", "Qwen")}},
		{ID: "gemini", Label: "Gemini CLI", On: true, Installed: &yes, SignedIn: &yes, Accounts: []heyaapi.AgentAccount{account("sub", "Google 订阅", "gemini", "Gemini")}},
	}
	d.page.Agents[1].Accounts[0].Cost = "metered"
	d.page.Agents[1].Accounts[1].Cost = "credits"
	main := heyaapi.AgentPick{Agent: "claude-code", Account: "sub", Model: "opus", Effort: "low"}
	write := heyaapi.AgentPick{Agent: "claude-code", Account: "sub", Model: sonnet.ID, Effort: "low"}
	d.page.Team.Main = main
	d.page.Team.Hand = map[string]heyaapi.AgentLane{
		"change":   {Primary: heyaapi.AgentAssignment{Kind: "pick", Pick: &write}},
		"check":    {Primary: heyaapi.AgentAssignment{Kind: "self"}},
		"research": {Primary: heyaapi.AgentAssignment{Kind: "self"}},
	}
	api.accounts().list = heyaapi.AccountsResponse{Accounts: []heyaapi.Account{
		{Name: "claude-sub", Kind: "claude", Label: sub.Label},
		{Name: "claude-api", Kind: "api", Agent: "claude", Label: paid.Label, BaseURL: "https://api.anthropic.com", SignedIn: &yes},
	}}
	reset := time.Date(2026, 11, 19, 8, 0, 0, 0, time.FixedZone("WIB", 7*3600)).UnixMilli()
	fiveReset := time.Date(2026, 11, 17, 12, 0, 0, 0, time.FixedZone("WIB", 7*3600)).UnixMilli()
	cost := "subscription"
	m := opus.ID
	api.teamData().ais = &heyaapi.AIs{Sources: []heyaapi.AISource{
		{ID: "claude-code/sub", Kind: "account", Label: sub.Label, QuotaAt: time.Date(2026, 11, 17, 9, 0, 0, 0, time.Local).UnixMilli(), Quota: []heyaapi.QuotaWindow{{Window: "week", Used: 28, ResetsAt: &reset}, {Window: "5h", Used: 12, ResetsAt: &fiveReset}}, Models: []heyaapi.AIModel{{Seat: "claude-opus", Label: opus.Label, Cost: &cost}}},
		{ID: "gemini/sub", Kind: "account", Quota: []heyaapi.QuotaWindow{{Window: "week", Used: 100}}},
	}}
	api.seats.Seats = append(api.seats.Seats, heyaapi.Seat{Name: "claude-opus", Model: &m, CanMain: true, CanLead: true})
	api.seatStatus.Seats = append(api.seatStatus.Seats, heyaapi.SeatStatus{Name: "claude-opus", Working: 2})
	api.switchesValue = heyaapi.SettingsSwitches{Machine: "Studio Mac", PrivacyMask: true}
	return api
}

func TestAgentsEnglishAndShots(t *testing.T) {
	original := i18n.Locale()
	t.Cleanup(func() { i18n.SetLocaleFunc(func() string { return original }) })
	for _, lang := range []string{"zh-Hans", "en"} {
		for _, dark := range []bool{false, true} {
			h, _ := readyAgents(t, agentsShotFixture())
			h.a.now = func() time.Time { return time.Date(2026, 11, 17, 9, 0, 0, 0, time.FixedZone("WIB", 7*3600)) }
			h.a.settingsTab = tabAIs
			tt := ui.NewTester(h.a.settingsView, 1200, 1000)
			tt.SetDark(dark)
			showLanguage(t, tt, lang)
			theme := map[bool]string{false: "light", true: "dark"}[dark]
			shot := func(name string) {
				tt.Frame()
				if dir := os.Getenv("HEYA_SHOT"); dir != "" {
					if err := os.MkdirAll(dir, 0755); err != nil {
						t.Fatal(err)
					}
					saveShot(t, tt, filepath.Join(dir, "agents-"+name+"-"+lang+"-"+theme+".png"))
				}
			}
			h.a.agentsSeg, h.a.agentsTool = agentSegAgents, "" // 供应商 is the first segment now
			shot("list")
			short, full := "体检和反馈", "体检和反馈"
			summary := "Claude 订阅、Claude 官方 API · 默认 Opus 5.5"
			if lang == "en" {
				short, full = "Check-up", "Check-up & feedback"
				summary = "Claude subscription, Claude 官方 API · Default Opus 5.5"
			}
			nav, ok := tt.Find(short)
			tab, tabOK := tt.AccessByRole(ui.RoleTab, full)
			if !ok || !tabOK || nav.W <= 0 || nav.X+nav.W > tab.Bounds.X+tab.Bounds.W {
				t.Errorf("%s %s: sidebar text %q %v (found %v), full tab label %q %v (found %v)", lang, theme, short, nav, ok, full, tab.Bounds, tabOK)
			}
			if _, ok := tt.Find(summary); !ok {
				t.Errorf("%s %s: missing localized account summary %q", lang, theme, summary)
			}

			if !tt.HasText("Opus 5.5") || tt.HasText("默认 opus") || tt.HasText("default opus") {
				t.Fatal(tt.Texts())
			}
			if lang == "en" {
				mustLabel(t, tt, "3 inactive tools")
			} else {
				mustLabel(t, tt, "未启用 3 个")
			}
			*h.a.agentMenu("inactive") = true
			shot("list-expanded")
			for _, name := range []string{"OpenCode", "Qwen Code", "Gemini CLI"} {
				mustLabel(t, tt, name)
			}
			h.a.agentsTool = "claude-code"
			shot("tool")
			if hasLabel(tt, "未核实") || hasLabel(tt, "Unverified") {
				t.Fatal(tt.Texts())
			}
			for _, name := range []string{"Claude Code", accountName("Claude 订阅"), "Claude 官方 API", "api.anthropic.com", "Fable 5.2", "Haiku 5.5"} {
				mustLabel(t, tt, name)
			}
			if lang == "en" {
				mustLabel(t, tt, "opus follows this")
				mustLabel(t, tt, "This week: 28% used")
			} else {
				mustLabel(t, tt, "opus 跟随这个")
				mustLabel(t, tt, "本周已用 28%")
				mustLabel(t, tt, "周四 08:00 重置")
				mustLabel(t, tt, "跑着 2 单")
			}
			if hasLabel(tt, "打开 opus 的操作") || tt.HasText("今天花了") {
				t.Fatal(tt.Texts())
			}
			for _, segment := range []struct {
				key, name string
				labels    []string
			}{
				{agentSegDivision, "division", []string{"Who does what", "Main agent", "Make changes", "Check the work", "Look things up", "Main agent does it", "Rules"}},
			} {
				h.a.agentsSeg, h.a.agentsTool = segment.key, ""
				h.a.aiManaging = false
				shot(segment.name)
				if lang == "en" {
					for _, label := range segment.labels {
						mustLabel(t, tt, label)
					}
				}
			}
			h.a.settingsTab = tabFeedback
			shot("checkup")
			if lang == "en" {
				heading, ok := tt.AccessByRole(ui.RoleText, full)
				if !ok || heading.Bounds.X < settingsSideWidth {
					t.Errorf("%s: missing full page heading %q, bounds %v", theme, full, heading)
				}
			}

		}
	}
}

func TestAgentsDetailShot(t *testing.T) {
	// The same fixture drives the bilingual screenshots and assertions.
	h, tt := readyAgents(t, agentsShotFixture())
	h.a.agentsTool = "claude-code"
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "agents-claude-code-detail.png"))
	}
	mustLabel(t, tt, "opus 跟随这个")
	if hasLabel(tt, "打开 opus 的操作") {
		t.Fatal("alias drawn separately")
	}
}

func TestAgyAgentsShot(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	api := agentsFixture()
	yes := true
	api.agentsData().page.Agents = append(api.agentsData().page.Agents, heyaapi.AgentRow{
		ID: "agy", Label: "Antigravity", On: true, Installed: &yes, SignedIn: &yes,
		Accounts: []heyaapi.AgentAccount{{
			ID: "google", Label: "Google", Cost: "subscription", On: true,
			Models: []heyaapi.AgentModel{{ID: "claude-opus-4-6-thinking", Label: "Claude Opus 4.6", On: true}},
		}},
	})
	var usage heyaapi.AppUsage
	if err := json.Unmarshal([]byte(`{"accounts":[{"account":"google","kind":"agy","label":"Antigravity","at":1795660000000,"windows":[
		{"window":"week","model":"gemini-weekly","used":20,"remaining":0.8,"resetsAt":null},
		{"window":"week","model":"3p-weekly","used":35,"remaining":0.65,"resetsAt":1796000400000},
		{"window":"5h","model":"3p-5h","used":60,"remaining":0.4,"resetsAt":1795669200000}
	]}]}`), &usage); err != nil {
		t.Fatal(err)
	}
	api.usageData().answer = usage
	h, tt := readyAgents(t, api)
	tt.SetDark(true)
	showLanguage(t, tt, "zh-Hans")
	openAgentTool(t, h.a, tt, "Antigravity")
	waitUntil(t, func() bool {
		tt.Frame()
		return hasLabel(tt, "Gemini 剩余 80%")
	})
	for _, label := range []string{"Antigravity", "周额度", "5 小时额度", "Gemini 剩余 80%", "Claude / GPT-OSS 剩余 65% · " + quotaResetLabel(1796000400000), "Claude / GPT-OSS 剩余 40% · " + quotaResetLabel(1795669200000)} {
		mustLabel(t, tt, label)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "agents-agy-detail-dark.png"))
	}
}
